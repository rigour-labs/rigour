/**
 * What in a changed file can carry rows to a write in another file, and on which lines: each export the flow can read
 * (a function, a value, a class, a re-export), with the file's own helpers it uses; and the code that calls what the
 * file imports (a caller passing rows to a write elsewhere). Types, interfaces, imports and comments carry nothing, so
 * a change only to them is never followed.
 */
import ts from 'typescript';
import { spanLines } from './rows.js';

/** Stands for the code that calls what the file imports. */
export const CALLS = '(calls)';
/** Stands for a name an importer cannot be matched on: a default export, or `export *`. */
export const ANY = '*';

/** By export name (or `CALLS`), the lines a change to which may change what reaches a write. */
export type Carriers = Map<string, number[]>;

export function carriersOf(source: ts.SourceFile): Carriers {
    const locals = localDeclarations(source);
    const carriers: Carriers = new Map();
    const add = (name: string, node: ts.Node) => carriers.set(name, [...new Set([...(carriers.get(name) ?? []), ...withHelpers(node, locals, source)])]);
    for (const statement of source.statements) {
        for (const name of exportedNames(statement)) add(name, statement);
        if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
            for (const element of statement.exportClause.elements) add(asImported(element.name.text), locals.get((element.propertyName ?? element.name).text) ?? statement);
        }
    }
    const imported = importedNames(source);
    const calls = source.statements.filter(statement => carriesCode(statement) && namesIn(statement).some(name => imported.has(name)));
    if (calls.length > 0) carriers.set(CALLS, [...new Set(calls.flatMap(statement => withHelpers(statement, locals, source)))]);
    return carriers;
}

/** The names a statement exports under: `export function f`, `export const a, b`, `export default …`, `export … from`. */
function exportedNames(statement: ts.Statement): string[] {
    if (ts.isExportAssignment(statement) || isCommonJsExport(statement)) return [ANY];
    if (ts.isExportDeclaration(statement)) return reExportedNames(statement);
    if (!carriesCode(statement)) return [];
    const modifiers = (ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined) ?? [];
    if (!modifiers.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) return [];
    if (modifiers.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) return [ANY];
    return declaredNames(statement);
}

/** `export … from`: the names it re-exports (any, for `export *`); a local list is read by `carriersOf`. */
function reExportedNames(statement: ts.ExportDeclaration): string[] {
    if (!statement.moduleSpecifier) return [];
    const clause = statement.exportClause;
    return !clause || ts.isNamespaceExport(clause) ? [ANY] : clause.elements.map(element => asImported(element.name.text));
}

/** The name an importer uses for an export: a default one (`export { f as default }`) is imported under any name. */
function asImported(name: string): string {
    return name === 'default' ? ANY : name;
}

/** `module.exports = …`, `module.exports.f = …` or `exports.f = …`: names an importer cannot be matched on. */
export function isCommonJsExport(statement: ts.Statement): statement is ts.ExpressionStatement & { expression: ts.BinaryExpression } {
    if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression) || statement.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return false;
    const target = statement.expression.left.getText().replace(/\s+/g, '');
    return /^(module\.exports|exports)(\.|$)/.test(target);
}

/** Code that runs: not a type, an interface, an import, an ambient declaration or an `export … from`. */
function carriesCode(statement: ts.Statement): boolean {
    if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isImportDeclaration(statement) || ts.isImportEqualsDeclaration(statement)) return false;
    if (ts.isExportDeclaration(statement) || ts.isModuleDeclaration(statement)) return false;
    const modifiers = (ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined) ?? [];
    return !modifiers.some(m => m.kind === ts.SyntaxKind.DeclareKeyword);
}

function declaredNames(statement: ts.Statement): string[] {
    if (ts.isVariableStatement(statement)) return statement.declarationList.declarations.flatMap(d => bindingNames(d.name));
    const name = (statement as ts.FunctionDeclaration | ts.ClassDeclaration | ts.EnumDeclaration).name;
    return name && ts.isIdentifier(name) ? [name.text] : [];
}

/** Top-level declarations that run, by name. */
function localDeclarations(source: ts.SourceFile): Map<string, ts.Statement> {
    const locals = new Map<string, ts.Statement>();
    for (const statement of source.statements) if (carriesCode(statement)) for (const name of declaredNames(statement)) locals.set(name, statement);
    return locals;
}

/** The node's lines and those of every top-level declaration it uses, and those they use. */
function withHelpers(node: ts.Node, locals: Map<string, ts.Statement>, source: ts.SourceFile): number[] {
    const seen = new Set<ts.Node>([node]);
    const queue = [node];
    for (let next = queue.pop(); next; next = queue.pop()) {
        for (const name of namesIn(next)) {
            const helper = locals.get(name);
            if (helper && !seen.has(helper)) { seen.add(helper); queue.push(helper); }
        }
    }
    return [...seen].flatMap(part => spanLines(part, source));
}

/** Every identifier written in the node. */
function namesIn(node: ts.Node): string[] {
    const names: string[] = [];
    const visit = (child: ts.Node): void => {
        if (ts.isIdentifier(child)) names.push(child.text);
        ts.forEachChild(child, visit);
    };
    visit(node);
    return names;
}

/** The local names of the file's value imports (`import { a }`, `import b`, `import * as c`, `const d = require(…)`). */
function importedNames(source: ts.SourceFile): Set<string> {
    const names = new Set<string>();
    for (const statement of source.statements) {
        if (ts.isVariableStatement(statement)) for (const name of requiredNames(statement)) names.add(name);
        if (ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference)) names.add(statement.name.text);
        const clause = ts.isImportDeclaration(statement) ? statement.importClause : undefined;
        if (clause && !clause.isTypeOnly) for (const name of clauseNames(clause)) names.add(name);
    }
    return names;
}

function clauseNames(clause: ts.ImportClause): string[] {
    const bindings = clause.namedBindings;
    const named = bindings && ts.isNamespaceImport(bindings) ? [bindings.name.text] : (bindings?.elements ?? []).filter(element => !element.isTypeOnly).map(element => element.name.text);
    return clause.name ? [clause.name.text, ...named] : named;
}

/** `const a = require('…')`: the names bound to a module loaded at runtime. */
function requiredNames(statement: ts.VariableStatement): string[] {
    return statement.declarationList.declarations.filter(d => d.initializer && ts.isCallExpression(d.initializer) && ts.isIdentifier(d.initializer.expression) && d.initializer.expression.text === 'require')
        .flatMap(d => (ts.isIdentifier(d.name) ? [d.name.text] : ts.isObjectBindingPattern(d.name) ? d.name.elements.flatMap(e => (ts.isIdentifier(e.name) ? [e.name.text] : [])) : []));
}

/** The names a declaration binds, through `{ a, b: c }` and `[d, ...e]` patterns. */
function bindingNames(name: ts.BindingName): string[] {
    if (ts.isIdentifier(name)) return [name.text];
    return (name.elements as ts.NodeArray<ts.ArrayBindingElement>).flatMap(element => (ts.isBindingElement(element) ? bindingNames(element.name) : []));
}
