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
    /**
     * Where a skip or a focus comes from: `modifier` for one that always applies (`.skip`, `.only`, `{ skip: true }`, a
     * bare `t.skip()`), `condition` for one that applies only when its condition holds (`skipIf`, `runIf`,
     * `{ skip: someCondition }`, `if (cond) t.skip()`).
     */
    modeFrom?: 'modifier' | 'condition';
}

const names = new Map(Object.entries({
    describe: 'suite', suite: 'suite', test: 'test', it: 'test', fit: 'test.only', xit: 'test.skip',
    xtest: 'test.skip', xdescribe: 'suite.skip', fdescribe: 'suite.only',
}));

/** The modules whose exports are test functions: Vitest, Jest's globals and Node's built-in runner. */
const RUNNERS = ['vitest', '@jest/globals', 'node:test'];
/** `node:test`'s default export is `test` itself (`import test from 'node:test'`, `const test = require('node:test')`). */
const NODE_TEST = ['node:test'];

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
            const runner = RUNNERS.includes(node.moduleSpecifier.text);
            const clause = node.importClause;
            if (clause?.name) bind(scope, clause.name, runner && NODE_TEST.includes(node.moduleSpecifier.text) ? 'test' : '');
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
            const runner = module && ts.isStringLiteral(module) && RUNNERS.includes(module.text);
            const nodeTest = runner && NODE_TEST.includes((module as ts.StringLiteral).text) && ts.isIdentifier(node.name);
            // `const test = baseTest.extend({ fixture })`: Vitest's test with fixtures is still `test`.
            const extended = init && ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === 'extend'
                && ts.isIdentifier(init.expression.expression) && ['test', 'it'].includes(lookup(init.expression.expression) ?? '');
            bind(owner, node.name, nodeTest || extended ? 'test' : runner ? '*' : '');
            if (runner && ts.isObjectBindingPattern(node.name)) for (const item of node.name.elements) {
                const key = item.propertyName ?? item.name;
                if (ts.isIdentifier(key)) bind(owner, item.name, names.get(key.text));
            }
        }
        ts.forEachChild(node, child => scan(child, scope, fn));
    }
    function lookup(name: ts.Identifier): string | undefined {
        for (let n: ts.Node | undefined = name; n; n = n.parent) {
            const bound = scopes.get(n)?.get(name.text);
            if (bound !== undefined) return bound;
        }
        return names.get(name.text);
    }
    scan(source, source, source);
    return lookup;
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

/**
 * A title written as a string, as a template (`` `reads ${format}` `` reads as `reads ${…}`: the same title on both
 * sides of a change), or as a name the file binds to one with `const`.
 */
function titleText(title: ts.Expression | undefined, source: ts.SourceFile): string | undefined {
    if (!title) return undefined;
    if (ts.isStringLiteralLike(title)) return title.text;
    if (ts.isTemplateExpression(title)) return title.head.text + title.templateSpans.map(span => '${…}' + span.literal.text).join('');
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

/** What an options argument (`{ skip: true }`, `{ todo: 'later' }`, `{ only: true }`, `{ skip: isWindows }`) does to a definition. */
function optionsMode(options: ts.ObjectLiteralExpression, source: ts.SourceFile): { mode: 'skip' | 'todo' | 'only'; from: 'modifier' } | { from: 'condition'; condition: string } | undefined {
    for (const property of options.properties) {
        if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) continue;
        const key = property.name.getText(source).replace(/^['"]|['"]$/g, '');
        if (key !== 'skip' && key !== 'todo' && key !== 'only') continue;
        const value = ts.isPropertyAssignment(property) ? property.initializer : property.name;
        if (value.kind === ts.SyntaxKind.FalseKeyword || (ts.isStringLiteralLike(value) && value.text === '')) continue;
        if (value.kind === ts.SyntaxKind.TrueKeyword || ts.isStringLiteralLike(value)) return { mode: key, from: 'modifier' };
        // `{ only: cond }` focuses nothing a review can tell; `{ skip: cond }` skips where `cond` holds.
        if (key !== 'only') return { from: 'condition', condition: value.getText(source) };
    }
    return undefined;
}

/**
 * A skip the test makes itself, through its context (`t.skip()`, `t.todo()` in Node's runner, `ctx.skip()` in
 * Vitest): one at the top of the body always applies, one under an `if` applies when that condition holds.
 */
function contextSkip(callback: ts.Expression, source: ts.SourceFile): { from: 'modifier' } | { from: 'condition'; condition: string } | undefined {
    if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) return undefined;
    const param = callback.parameters[0]?.name;
    if (!param) return undefined;
    const named = ts.isIdentifier(param) ? { object: param.text } : ts.isObjectBindingPattern(param)
        ? { bare: param.elements.filter(e => ts.isIdentifier(e.name) && ['skip', 'todo'].includes(((e.propertyName ?? e.name) as ts.Identifier).text)).map(e => (e.name as ts.Identifier).text) }
        : undefined;
    if (!named) return undefined;
    let found: { from: 'modifier' } | { from: 'condition'; condition: string } | undefined;
    const visit = (node: ts.Node, condition: string | undefined): void => {
        if (found) return;
        // A nested function (a callback, a helper) is not the test's own flow; a nested test is its own definition.
        if (node !== callback.body && ts.isFunctionLike(node)) return;
        if (ts.isCallExpression(node)) {
            const callee = node.expression;
            const skips = 'object' in named
                ? ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === named.object && ['skip', 'todo'].includes(callee.name.text)
                : ts.isIdentifier(callee) && named.bare.includes(callee.text);
            if (skips) {
                found = condition === undefined ? { from: 'modifier' } : { from: 'condition', condition };
                return;
            }
        }
        if (ts.isIfStatement(node)) {
            const inner = condition === undefined ? node.expression.getText(source) : condition + ' && ' + node.expression.getText(source);
            visit(node.expression, condition);
            visit(node.thenStatement, inner);
            if (node.elseStatement) visit(node.elseStatement, condition === undefined ? '!(' + node.expression.getText(source) + ')' : condition);
            return;
        }
        if (ts.isConditionalExpression(node) || (ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind))) {
            const guard = ts.isConditionalExpression(node) ? node.condition : node.left;
            visit(guard, condition);
            const rest = ts.isConditionalExpression(node) ? [node.whenTrue, node.whenFalse] : [node.right];
            for (const branch of rest) visit(branch, condition ?? guard.getText(source));
            return;
        }
        ts.forEachChild(node, child => visit(child, condition));
    };
    visit(callback.body, undefined);
    return found;
}

/** A call that defines a test or a suite, as `testDefinitions` reads it. */
interface Call {
    node: ts.CallExpression;
    /** The table or condition call that returns the runner (`it.each(rows)`, `it.skipIf(cond)`). */
    table: ts.LeftHandSideExpression | undefined;
    modifiers: string[];
    /** The mode the runner's own name carries (`xit`, `fit`). */
    aliasMode: string | undefined;
    /** A test's function, where a skip through its context is looked for. */
    testBody: ts.Expression | undefined;
}

/** How a definition runs: skipped, focused or as usual, and whether always or only where a condition holds. */
function modeOf({ node, table, modifiers, aliasMode, testBody }: Call, source: ts.SourceFile) {
    const options = node.arguments.length > 2 && ts.isObjectLiteralExpression(node.arguments[1]) ? optionsMode(node.arguments[1], source) : undefined;
    // `skipIf` and `runIf` leave the test out when their condition says so: skipped, as far as a review can tell.
    const wrapper = table && ts.isPropertyAccessExpression(table) && ts.isCallExpression(node.expression) ? table.name.text : undefined;
    const wrapped = wrapper === 'skipIf' || wrapper === 'runIf' ? (node.expression as ts.CallExpression).arguments[0]?.getText(source) ?? '' : undefined;
    const inBody = testBody ? contextSkip(testBody, source) : undefined;
    // `skipIf(true)` and `runIf(false)` are a bare skip written another way.
    const always = (wrapper === 'skipIf' && wrapped === 'true') || (wrapper === 'runIf' && wrapped === 'false') ? 'skip' : undefined;
    const fixed = aliasMode ?? modifiers.find(m => ['skip', 'todo', 'only'].includes(m)) ?? always
        ?? (options?.from === 'modifier' ? options.mode : undefined) ?? (inBody?.from === 'modifier' ? 'skip' : undefined);
    const condition = (always ? undefined : wrapped) ?? (options?.from === 'condition' ? options.condition : undefined)
        ?? (inBody?.from === 'condition' ? inBody.condition : undefined);
    const mode = fixed ?? (condition !== undefined ? 'skip' : undefined);
    const modeFrom = fixed ? 'modifier' as const : mode ? 'condition' as const : undefined;
    return { mode, modeFrom, condition };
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
            // `test.extend({ fixture })` makes a runner with fixtures; it defines no test.
            if (builtin && modifiers[modifiers.length - 1] === 'extend') builtin = undefined;
            if (builtin) {
                const [type, aliasMode] = builtin.split('.');
                const name = titleText(node.arguments[0], source);
                const allowed = table ? EACH_MODIFIERS : MODIFIERS;
                if (name === undefined || modifiers.some(m => !allowed.includes(m))) {
                    partial = true;
                    return;
                }
                // The function: `test(title, fn)`, `test(title, options, fn)` (Node's runner, Vitest) or
                // `test(title, fn, timeout)` (Jest, Vitest).
                const callback = testCallback(node.arguments);
                const { mode, modeFrom, condition } = modeOf({ node, table, modifiers, aliasMode, testBody: type === 'test' ? callback : undefined }, source);
                const runnable = active && mode !== 'skip' && mode !== 'todo';
                // Skipped only where its condition holds (`it.skipIf(process.platform === 'win32')`): a note, as for Python.
                const conditional = modeFrom === 'condition' && PLATFORM_CONDITION.test(condition ?? '');
                definitions.push({
                    kind: type === 'suite' ? 'suite' : 'test', name, group: JSON.stringify(parents),
                    mode: mode === 'only' ? 'only' : mode ? 'skip' : 'normal', runnable, file,
                    line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
                    declaration: (table ? table.getText(source) + '(…)' : node.expression.getText(source)) + '(' + JSON.stringify(name) + ', …)',
                    body: callback?.getText(source),
                    ...(conditional ? { conditional } : {}),
                    ...(modeFrom ? { modeFrom } : {}),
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

/**
 * The test's function among a test call's arguments after the title: the last function written in place, or else the
 * last argument that is not a timeout (a number) or an options object, such as a function passed by name.
 */
function testCallback(args: ts.NodeArray<ts.Expression>): ts.Expression | undefined {
    const rest = args.slice(1);
    const written = rest.filter(a => ts.isArrowFunction(a) || ts.isFunctionExpression(a));
    if (written.length) return written[written.length - 1];
    const named = rest.filter(a => !ts.isNumericLiteral(a) && !ts.isObjectLiteralExpression(a));
    return named[named.length - 1];
}
