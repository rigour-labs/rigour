/** What the code behind one exported name uses from outside its module: the packages it is built on. */
import ts from 'typescript';
import type { JsFacts } from './js-facts.js';
import type { SourceFile } from './repo-files.js';

export interface UsedFrom {
    /** The import as written, or a global (`fetch`). */
    from: string;
    /** The name used of it; `*` for all of it. */
    name: string;
    /** How many lines of code stand between the name and what it uses. */
    lines: number;
}

/** What code uses without importing it, and a project may have its own version of. */
export const GLOBAL_NAMES = new Set(['fetch', 'console', 'process.env']);

/** Reads a module once, and says for any name it exports what the code behind it uses from other modules, through the module's own helpers. */
export function readDeclarations(source: SourceFile, facts: JsFacts): (name: string) => UsedFrom[] {
    const kind = /x$/.test(source.file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const parsed = ts.createSourceFile(source.file, source.text, ts.ScriptTarget.Latest, true, kind);
    const declared = declarationsOf(parsed);
    const imported = new Map(facts.imports.flatMap(i => i.values.map(v => [v.local, { from: i.from, name: v.name }] as const)));
    const lineOf = (position: number) => parsed.getLineAndCharacterOfPosition(position).line;
    return name => {
        const passedOn = facts.reExports.flatMap(r => r.names.filter(([exported]) => exported === name).map(([, original]) => ({ from: r.from, name: original, lines: 0 })));
        if (passedOn.length) return passedOn;
        const seen = new Set<string>();
        const used = new Map<string, Omit<UsedFrom, 'lines'>>();
        let lines = 0;
        for (const queue = [declared.exported.get(name) ?? name]; queue.length;) {
            const next = queue.shift()!;
            if (seen.has(next)) continue;
            seen.add(next);
            const node = declared.nodes.get(next);
            const outside = imported.get(next) ?? (GLOBAL_NAMES.has(next) && !node ? { from: next, name: '*' } : undefined);
            if (outside) used.set(`${outside.from}\0${outside.name}`, outside);
            if (!node) continue;
            lines += lineOf(node.end) - lineOf(node.getStart()) + 1;
            queue.push(...namesIn(node));
        }
        return [...used.values()].map(u => ({ ...u, lines }));
    };
}

interface Declared { nodes: Map<string, ts.Node>; exported: Map<string, string> }

/** Each top-level declaration by its name, and the names the module gives them as it exports them. */
function declarationsOf(parsed: ts.SourceFile): Declared {
    const declared: Declared = { nodes: new Map(), exported: new Map() };
    for (const statement of parsed.statements) {
        if (ts.isVariableStatement(statement)) statement.declarationList.declarations.forEach(d => bindingNames(d.name).forEach(name => declared.nodes.set(name, d)));
        else if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) declareNamed(declared, statement);
        else if (ts.isExportAssignment(statement)) declared.nodes.set('default', statement.expression);
        else if (ts.isExportDeclaration(statement)) declareExports(declared, statement);
    }
    return declared;
}

function declareNamed({ nodes, exported }: Declared, node: ts.FunctionDeclaration | ts.ClassDeclaration): void {
    const name = node.name?.text ?? 'default';
    nodes.set(name, node);
    if (isDefault(node)) exported.set('default', name);
}

function declareExports({ exported }: Declared, node: ts.ExportDeclaration): void {
    if (node.moduleSpecifier || !node.exportClause || !ts.isNamedExports(node.exportClause)) return;
    for (const e of node.exportClause.elements) exported.set(e.name.text, (e.propertyName ?? e.name).text);
}

const isDefault = (node: ts.FunctionDeclaration | ts.ClassDeclaration): boolean => !!node.modifiers?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword);

function bindingNames(name: ts.BindingName): string[] {
    if (ts.isIdentifier(name)) return [name.text];
    return name.elements.flatMap(e => (ts.isBindingElement(e) ? bindingNames(e.name) : []));
}

/** The names a declaration uses as values: not its own, not a property's, not a type's. */
function namesIn(root: ts.Node): string[] {
    const names: string[] = [];
    const visit = (node: ts.Node): void => {
        if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
        if (ts.isPropertyAccessExpression(node)) return node.getText() === 'process.env' ? void names.push('process.env') : visit(node.expression);
        if (ts.isPropertyAssignment(node)) return visit(node.initializer);
        if (ts.isJsxAttribute(node)) return node.initializer ? visit(node.initializer) : undefined;
        if (ts.isIdentifier(node)) names.push(node.text);
        ts.forEachChild(node, visit);
    };
    visit(root);
    return names;
}
