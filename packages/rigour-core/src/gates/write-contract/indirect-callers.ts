/**
 * An importer that reaches a function's module other than by an `import` declaration the flow reads: a re-export
 * (`export { f } from`, `export * from`), whose own importers can call it unseen, or `require()` / `import()`. Its
 * callers are not followed, so the parameter they fill is a write not judged (limit), never judged on the callers found.
 */
import ts from 'typescript';
import { LimitReached, type Flow } from './shape.js';

export const RE_EXPORTED = 'callers through a re-export not followed';
export const REQUIRED = 'callers through require() or import() not followed';

/** Throws `LimitReached` when this importer re-exports `exported` from the module, or loads the module at runtime. */
export function refuseIndirect(source: ts.SourceFile, module: ts.SourceFile, exported: string, flow: Flow): void {
    const resolves = (specifier: ts.Expression | undefined) => !!specifier && ts.isStringLiteralLike(specifier) && flow.state.sources.imported(source, specifier.text) === module;
    for (const statement of source.statements) {
        if (ts.isExportDeclaration(statement) && resolves(statement.moduleSpecifier) && reExports(statement, exported)) throw new LimitReached(RE_EXPORTED);
    }
    if (/\brequire\s*\(|\bimport\s*\(/.test(source.text) && loads(source, resolves)) throw new LimitReached(REQUIRED);
}

/** `export * from`, `export * as ns from`, or a list that names it. */
function reExports(statement: ts.ExportDeclaration, exported: string): boolean {
    const clause = statement.exportClause;
    if (!clause || ts.isNamespaceExport(clause)) return true;
    return clause.elements.some(element => (element.propertyName ?? element.name).text === exported);
}

/** `require('…')` or `import('…')` of the module anywhere in the file. */
function loads(source: ts.SourceFile, resolves: (specifier: ts.Expression | undefined) => boolean): boolean {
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
