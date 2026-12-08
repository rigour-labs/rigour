/**
 * Where a function's parameter gets its value: every call of the function in its own file and in the files that
 * import its module (the run's reverse imports), or the array an inline callback is iterating. Any other use of the
 * function (stored, passed somewhere the flow cannot follow) makes the parameter unknown.
 */
import ts from 'typescript';
import { moduleOf, type FunctionNode } from './functions.js';
import { bindingOf, usesOf } from './scope.js';
import { refuseIndirect } from './indirect-callers.js';
import type { Flow } from './shape.js';

/** A value a parameter receives: an argument written at a call, or an element of the array a callback iterates. */
export type Site = { argument: ts.Expression | undefined } | { element: ts.Expression };

const ITERATORS = new Set(['map', 'forEach', 'flatMap', 'filter', 'some', 'every', 'find']);

/** The array an inline callback is given to (`rows.map(row => …)`): its first parameter is one of its elements. */
export function iterated(fn: FunctionNode): ts.Expression | undefined {
    const call = fn.parent;
    if (!ts.isCallExpression(call) || call.arguments[0] !== fn || !ts.isPropertyAccessExpression(call.expression) || !ITERATORS.has(call.expression.name.text)) return undefined;
    return call.expression.expression;
}

/** What parameter `index` of this function receives at every call the flow can see; undefined when any is unreadable or there is none. */
export function callSites(fn: FunctionNode, index: number, flow: Flow): Site[] | undefined {
    const name = nameOf(fn);
    const binding = name && bindingOf(name);
    if (!name || !binding) return undefined;
    const references: ts.Expression[] = usesOf(binding, name.text);
    for (const exported of exportedAs(fn, name)) references.push(...importedUses(fn.getSourceFile(), exported, flow));
    const sites = references.filter(reference => !ts.isExportAssignment(reference.parent)).map(reference => siteOf(reference, index));
    return sites.length > 0 && sites.every(site => site !== undefined) ? sites as Site[] : undefined;
}

function nameOf(fn: FunctionNode): ts.Identifier | undefined {
    if (ts.isFunctionDeclaration(fn)) return fn.name;
    const parent = fn.parent;
    return ts.isVariableDeclaration(parent) && parent.initializer === fn && ts.isIdentifier(parent.name) ? parent.name : undefined;
}

/** The names other modules import it by: `export function f`, `export const f`, `export { f as g }`, `export default f`. */
function exportedAs(fn: FunctionNode, name: ts.Identifier): string[] {
    const statement = ts.isFunctionDeclaration(fn) ? fn : fn.parent.parent.parent;
    const modifiers = (ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined) ?? [];
    const direct = modifiers.some(m => m.kind === ts.SyntaxKind.ExportKeyword) ? [modifiers.some(m => m.kind === ts.SyntaxKind.DefaultKeyword) ? 'default' : name.text] : [];
    return [...direct, ...fn.getSourceFile().statements.flatMap(top => listedAs(top, name.text))];
}

/** `export default f` or `export { f as g }`: the names a later statement exports it under. */
function listedAs(top: ts.Statement, local: string): string[] {
    if (ts.isExportAssignment(top)) return ts.isIdentifier(top.expression) && top.expression.text === local ? ['default'] : [];
    if (!ts.isExportDeclaration(top) || top.moduleSpecifier || !top.exportClause || !ts.isNamedExports(top.exportClause)) return [];
    return top.exportClause.elements.filter(element => (element.propertyName ?? element.name).text === local).map(element => element.name.text);
}

/** Uses of a name a module exports, in the files that import that module: through a named, default or namespace import. */
function importedUses(module: ts.SourceFile, exported: string, flow: Flow): ts.Expression[] {
    const uses: ts.Expression[] = [];
    for (const source of flow.state.sources.importers(module, exported === 'default' ? '' : exported)) {
        refuseIndirect(source, module, exported, flow);
        for (const statement of source.statements) {
            if (ts.isImportDeclaration(statement) && statement.importClause && moduleOf(statement, flow) === module) uses.push(...clauseUses(statement.importClause, exported));
        }
    }
    return uses;
}

function clauseUses(clause: ts.ImportClause, exported: string): ts.Expression[] {
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) return namespaceUses(bindings, exported);
    const named = bindings?.elements.find(e => (e.propertyName ?? e.name).text === exported)?.name;
    return [exported === 'default' ? clause.name : undefined, named].flatMap(name => localUses(name));
}

function localUses(name: ts.Identifier | undefined): ts.Identifier[] {
    const binding = name && bindingOf(name);
    return binding ? usesOf(binding, name!.text) : [];
}

/** `ns.f(…)`: the property access stands for the function; any other use of the namespace is left as it is. */
function namespaceUses(namespace: ts.NamespaceImport, exported: string): ts.Expression[] {
    return localUses(namespace.name).map(use => (ts.isPropertyAccessExpression(use.parent) && use.parent.name.text === exported ? use.parent : use))
        .filter(use => !ts.isIdentifier(use) || !ts.isPropertyAccessExpression(use.parent));
}

/** A call of it (`f(rows)`), or it given to an array method (`groups.map(f)`); undefined for any other use. */
function siteOf(reference: ts.Expression, index: number): Site | undefined {
    const parent = reference.parent;
    if (ts.isCallExpression(parent) && parent.expression === reference) {
        return parent.arguments.slice(0, index + 1).some(ts.isSpreadElement) ? undefined : { argument: parent.arguments[index] };
    }
    if (ts.isCallExpression(parent) && parent.arguments[0] === reference && index === 0 && ts.isPropertyAccessExpression(parent.expression) && ITERATORS.has(parent.expression.name.text)) {
        return { element: parent.expression.expression };
    }
    return undefined;
}
