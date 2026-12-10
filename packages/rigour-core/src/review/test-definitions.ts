import ts from 'typescript';
import { PLATFORM_CONDITION } from './skip-condition.js';

export interface TestLocation {
    file: string;
    line: number;
    declaration: string;
    group: string;
}

export interface Definition extends TestLocation {
    kind: 'suite' | 'test';
    name: string;
    mode: 'normal' | 'skip' | 'only';
    runnable: boolean;
    body?: string;
    /** Skipped only by a `skipIf`/`runIf` whose condition is the platform, runtime version or environment (skip-condition.ts). */
    conditional?: boolean;
}

const names = new Map(Object.entries({
    describe: 'suite', suite: 'suite', test: 'test', it: 'test', fit: 'test.only', xit: 'test.skip',
    xtest: 'test.skip', xdescribe: 'suite.skip', fdescribe: 'suite.only',
}));

/** Resolve imports and shadowed globals without loading the runner, config, or project dependencies. */
function bindingsOf(source: ts.SourceFile) {
    const scopes = new Map<ts.Node, Map<string, string>>();
    function bind(scope: ts.Node, name: ts.BindingName, value = '') {
        if (!ts.isIdentifier(name)) {
            for (const item of name.elements) if (ts.isBindingElement(item)) bind(scope, item.name);
            return;
        }
        const scopeNames = scopes.get(scope) ?? new Map<string, string>();
        scopeNames.set(name.text, value);
        scopes.set(scope, scopeNames);
    }
    function scan(node: ts.Node, scope: ts.Node, fn: ts.Node): void {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
            const runner = ['vitest', '@jest/globals'].includes(node.moduleSpecifier.text);
            const clause = node.importClause;
            if (clause?.name) bind(scope, clause.name);
            const imports = clause?.namedBindings;
            if (imports && ts.isNamespaceImport(imports)) bind(scope, imports.name, runner ? '*' : '');
            if (imports && ts.isNamedImports(imports)) for (const spec of imports.elements) {
                bind(scope, spec.name, runner ? names.get((spec.propertyName ?? spec.name).text) : '');
            }
            return;
        }
        if (ts.isFunctionDeclaration(node) && node.name) bind(scope, node.name);
        if (ts.isFunctionLike(node)) {
            scope = node;
            fn = node;
            for (const param of node.parameters) bind(scope, param.name);
        } else if (ts.isBlock(node) || ts.isCatchClause(node) || ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) scope = node;
        if (ts.isVariableDeclaration(node)) {
            const owner = ts.isVariableDeclarationList(node.parent) && !(node.parent.flags & ts.NodeFlags.BlockScoped) ? fn : scope;
            const init = node.initializer;
            const module = init && ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === 'require' ? init.arguments[0] : undefined;
            const runner = module && ts.isStringLiteral(module) && ['vitest', '@jest/globals'].includes(module.text);
            bind(owner, node.name, runner ? '*' : '');
            if (runner && ts.isObjectBindingPattern(node.name)) for (const item of node.name.elements) {
                const key = item.propertyName ?? item.name;
                if (ts.isIdentifier(key)) bind(owner, item.name, names.get(key.text));
            }
        }
        ts.forEachChild(node, child => scan(child, scope, fn));
    }
    scan(source, source, source);
    return (name: ts.Identifier) => {
        for (let n: ts.Node | undefined = name; n; n = n.parent) {
            const bound = scopes.get(n)?.get(name.text);
            if (bound !== undefined) return bound;
        }
        return names.get(name.text);
    };
}

const MODIFIERS = ['skip', 'todo', 'only', 'concurrent', 'sequential'];
/** Calls that return the runner: a table (`each`, vitest's `for`), or a condition (vitest's `skipIf`, `runIf`). */
const WRAPPERS = ['each', 'for', 'skipIf', 'runIf'];
const EACH_MODIFIERS = [...MODIFIERS, ...WRAPPERS];

/** The runner expression of a call that returns the runner (`it.each(table)`, `it.each\`table\``, `it.skipIf(cond)`), or undefined for any other. */
function eachTable(callee: ts.Expression): ts.LeftHandSideExpression | undefined {
    const inner = ts.isCallExpression(callee) ? callee.expression : ts.isTaggedTemplateExpression(callee) ? callee.tag : undefined;
    return inner && ts.isPropertyAccessExpression(inner) && WRAPPERS.includes(inner.name.text) ? inner : undefined;
}

/** A title written as a string, or as a name the file binds to one with `const`. */
function titleText(title: ts.Expression | undefined, source: ts.SourceFile): string | undefined {
    if (!title) return undefined;
    if (ts.isStringLiteralLike(title)) return title.text;
    if (!ts.isIdentifier(title)) return undefined;
    let found: string | undefined;
    const visit = (node: ts.Node): void => {
        if (found !== undefined) return;
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === title.text && node.initializer && ts.isStringLiteralLike(node.initializer)
            && ts.isVariableDeclarationList(node.parent) && node.parent.flags & ts.NodeFlags.Const) found = node.initializer.text;
        else ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
}

export function testDefinitions(file: string, text: string): { definitions: Definition[]; partial: boolean } {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const resolve = bindingsOf(source);
    const definitions: Definition[] = [];
    let partial = !!(source as ts.SourceFile & { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics?.length;
    function visit(node: ts.Node, parents: string[], active: boolean): void {
        if (ts.isCallExpression(node)) {
            // `it.each(table)('title %s', fn)` and `it.each\`table\`('title', fn)`: the table call names the runner.
            const table = eachTable(node.expression);
            let expr = table ?? node.expression;
            const modifiers: string[] = [];
            while (ts.isPropertyAccessExpression(expr)) {
                modifiers.unshift(expr.name.text);
                expr = expr.expression as ts.LeftHandSideExpression;
            }
            let builtin = ts.isIdentifier(expr) ? resolve(expr) : undefined;
            if (builtin === '*') builtin = names.get(modifiers.shift() ?? '');
            if (builtin) {
                const [type, aliasMode] = builtin.split('.');
                const name = titleText(node.arguments[0], source);
                const allowed = table ? EACH_MODIFIERS : MODIFIERS;
                if (name === undefined || modifiers.some(m => !allowed.includes(m))) {
                    partial = true;
                    return;
                }
                // `skipIf` and `runIf` leave the test out when their condition says so: skipped, as far as a review can tell.
                const mode = aliasMode ?? modifiers.find(m => ['skip', 'todo', 'only'].includes(m)) ?? (modifiers.some(m => m === 'skipIf' || m === 'runIf') ? 'skip' : undefined);
                const callback = node.arguments[1];
                const runnable = active && mode !== 'skip' && mode !== 'todo';
                // Skipped only where its condition holds (`it.skipIf(process.platform === 'win32')`): a note, as for Python.
                const wrapper = table && ts.isPropertyAccessExpression(table) && ts.isCallExpression(node.expression) ? table.name.text : undefined;
                const condition = (wrapper === 'skipIf' || wrapper === 'runIf') ? (node.expression as ts.CallExpression).arguments[0]?.getText(source) : undefined;
                const conditional = !aliasMode && !modifiers.includes('skip') && condition !== undefined && PLATFORM_CONDITION.test(condition);
                definitions.push({
                    kind: type === 'suite' ? 'suite' : 'test', name, group: JSON.stringify(parents),
                    mode: mode === 'only' ? 'only' : mode ? 'skip' : 'normal', runnable, file,
                    line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
                    declaration: (table ? table.getText(source) + '(…)' : node.expression.getText(source)) + '(' + JSON.stringify(name) + ', …)',
                    body: callback?.getText(source),
                    ...(conditional ? { conditional } : {}),
                });
                if (type === 'suite' && callback) visit(callback, [...parents, name], runnable);
                return;
            }
        }
        ts.forEachChild(node, child => visit(child, parents, active));
    }
    visit(source, [], true);
    return { definitions, partial };
}
