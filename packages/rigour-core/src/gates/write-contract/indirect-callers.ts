/**
 * An importer that reaches a function's module other than by an `import` declaration the flow reads: a re-export
 * (`export { f } from`, `export * from`, or an import it exports again: `export { f }`, `export default f`,
 * `export const g = f`), whose own importers can call it unseen; or a load at runtime (`require()`, `import()`,
 * `import s = require()`). Its callers are not followed, so the parameter they fill is a write not judged (limit),
 * never judged on the callers found.
 */
import ts from 'typescript';
import { unwrapExpression } from './rows.js';
import { LimitReached, type Flow } from './shape.js';

const RE_EXPORTED = 'callers through a re-export not followed';
const REQUIRED = 'callers through require() or import() not followed';

type Resolves = (specifier: ts.Expression | undefined) => boolean;

/** Throws `LimitReached` when this importer re-exports `exported` from the module, or loads the module at runtime. */
export function refuseIndirect(source: ts.SourceFile, module: ts.SourceFile, exported: string, flow: Flow): void {
    const resolves: Resolves = specifier => !!specifier && ts.isStringLiteralLike(specifier) && flow.state.sources.imported(source, specifier.text) === module;
    const locals = importedAs(source, resolves, exported);
    for (const statement of source.statements) {
        const reason = indirectly(statement, resolves, exported, locals);
        if (reason) throw new LimitReached(reason);
    }
    if (/\brequire\s*\(|\bimport\s*\(/.test(source.text) && loads(source, resolves)) throw new LimitReached(REQUIRED);
}

/** How one statement hands the export on or loads the module, if it does. */
function indirectly(statement: ts.Statement, resolves: Resolves, exported: string, locals: Set<string>): string | undefined {
    if (ts.isExportDeclaration(statement) && resolves(statement.moduleSpecifier) && reExports(statement, exported)) return RE_EXPORTED;
    if (locals.size > 0 && exportsAgain(statement, locals)) return RE_EXPORTED;
    const loaded = ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference) && resolves(statement.moduleReference.expression);
    return loaded ? REQUIRED : undefined;
}

/** `export * from`, `export * as ns from`, or a list that names it. */
function reExports(statement: ts.ExportDeclaration, exported: string): boolean {
    const clause = statement.exportClause;
    if (!clause || ts.isNamespaceExport(clause)) return true;
    return clause.elements.some(element => (element.propertyName ?? element.name).text === exported);
}

/** The local names the importer binds the export to (or the whole module, for `import * as ns`). */
function importedAs(source: ts.SourceFile, resolves: Resolves, exported: string): Set<string> {
    const names = new Set<string>();
    for (const statement of source.statements) {
        const clause = ts.isImportDeclaration(statement) && resolves(statement.moduleSpecifier) ? statement.importClause : undefined;
        for (const name of clause ? boundTo(clause, exported) : []) names.add(name);
    }
    return names;
}

function boundTo(clause: ts.ImportClause, exported: string): string[] {
    const bindings = clause.namedBindings;
    const named = bindings && ts.isNamespaceImport(bindings) ? [bindings.name.text]
        : (bindings?.elements ?? []).filter(element => (element.propertyName ?? element.name).text === exported).map(element => element.name.text);
    return clause.name && exported === 'default' ? [clause.name.text, ...named] : named;
}

/** `export { f }`, `export default f`, `export const g = f` (or `ns.f`, or `ns`): the import handed on to other modules. */
function exportsAgain(statement: ts.Statement, locals: Set<string>): boolean {
    if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        return statement.exportClause.elements.some(element => locals.has((element.propertyName ?? element.name).text));
    }
    if (ts.isExportAssignment(statement)) return handsOn(statement.expression, locals);
    const exported = ts.isVariableStatement(statement) && statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
    return !!exported && (statement as ts.VariableStatement).declarationList.declarations.some(d => !!d.initializer && handsOn(d.initializer, locals));
}

/** The value is the import itself (`f`, `ns.f`, `ns`), not a call of it or anything built from it. */
function handsOn(expression: ts.Expression, locals: Set<string>): boolean {
    const node = unwrapExpression(expression);
    if (ts.isIdentifier(node)) return locals.has(node.text);
    return ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && locals.has(node.expression.text);
}

/** `require('…')` or `import('…')` of the module anywhere in the file. */
function loads(source: ts.SourceFile, resolves: Resolves): boolean {
    let found = false;
    const visit = (node: ts.Node): void => {
        if (found) return;
        if (ts.isCallExpression(node) && isLoader(node.expression) && resolves(node.arguments[0])) found = true;
        else ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
}

function isLoader(callee: ts.Expression): boolean {
    return callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require');
}
