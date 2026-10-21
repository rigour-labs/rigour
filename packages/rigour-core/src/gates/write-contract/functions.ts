/**
 * Functions the row flow can follow: a call's callee resolved to its declaration in the same file or a relative
 * import (a function declaration, or a `const f = (…) =>` / `function` expression), and what a declaration a name
 * was imported as is in the file it came from.
 */
import ts from 'typescript';
import { bindingOf } from './scope.js';
import { unwrapExpression } from './rows.js';
import type { Flow } from './shape.js';

export type FunctionNode = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;

/** The function a callee names, or undefined when it is not one the flow can read. */
export function functionOf(callee: ts.Expression, flow: Flow): FunctionNode | undefined {
    const node = unwrapExpression(callee);
    if (isInline(node)) return node;
    const declaration = declarationOf(node, flow);
    if (declaration && ts.isFunctionDeclaration(declaration)) return declaration.body ? declaration : undefined;
    const initializer = declaration && constInitializer(declaration);
    return initializer && isInline(initializer) ? initializer : undefined;
}

function isInline(node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression {
    return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

/** What a `const` declaration holds, unwrapped; undefined for anything else. */
export function constInitializer(declaration: ts.Node): ts.Expression | undefined {
    return ts.isVariableDeclaration(declaration) && isConst(declaration) && declaration.initializer ? unwrapExpression(declaration.initializer) : undefined;
}

/**
 * What a name or `namespace.name` refers to, followed through imports: a variable, a function, a parameter, or
 * undefined when it is a package's or cannot be found.
 */
export function declarationOf(node: ts.Expression, flow: Flow): ts.Node | undefined {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
        const namespace = bindingOf(node.expression)?.declaration;
        return namespace && ts.isNamespaceImport(namespace) ? exportedFrom(namespace.parent.parent, node.name.text, flow) : undefined;
    }
    if (!ts.isIdentifier(node)) return undefined;
    const declaration = bindingOf(node)?.declaration;
    if (declaration && ts.isImportSpecifier(declaration)) return exportedFrom(declaration.parent.parent.parent, (declaration.propertyName ?? declaration.name).text, flow);
    if (declaration && ts.isImportClause(declaration)) return exportedFrom(declaration.parent, 'default', flow);
    return declaration;
}

/** The module an import names, when it is a relative one the flow can read. */
export function moduleOf(declaration: ts.ImportDeclaration, flow: Flow): ts.SourceFile | undefined {
    const specifier = declaration.moduleSpecifier;
    return ts.isStringLiteralLike(specifier) ? flow.state.sources.imported(declaration.getSourceFile(), specifier.text) : undefined;
}

/** The package an import names (`lodash`), when it is not a relative one. */
export function packageOf(declaration: ts.Node): string | undefined {
    const statement = ts.isImportSpecifier(declaration) ? declaration.parent.parent.parent : ts.isImportClause(declaration) ? declaration.parent : ts.isNamespaceImport(declaration) ? declaration.parent.parent : undefined;
    const specifier = statement?.moduleSpecifier;
    return specifier && ts.isStringLiteralLike(specifier) && !specifier.text.startsWith('.') ? specifier.text : undefined;
}

/** The expressions a function returns, or undefined when one path returns nothing or there are none. */
export function returnsOf(fn: FunctionNode): ts.Expression[] | undefined {
    if (!fn.body) return undefined;
    if (!ts.isBlock(fn.body)) return [fn.body];
    const returns: ts.ReturnStatement[] = [];
    const visit = (node: ts.Node): void => {
        if (ts.isReturnStatement(node)) returns.push(node);
        else if (!ts.isFunctionLike(node) && !ts.isClassLike(node)) ts.forEachChild(node, visit);
    };
    ts.forEachChild(fn.body, visit);
    return returns.length > 0 && returns.every(r => r.expression) ? returns.map(r => r.expression!) : undefined;
}

export function isConst(declaration: ts.VariableDeclaration): boolean {
    return (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) !== 0;
}

/** The top-level declaration a module exports under this name: `export function`, `export const`, `export { a as name }`, `export default`. */
function exportedFrom(statement: ts.Node, name: string, flow: Flow): ts.Node | undefined {
    const module = ts.isImportDeclaration(statement) ? moduleOf(statement, flow) : undefined;
    if (!module) return undefined;
    for (const top of module.statements) {
        const found = exportedBy(top, name);
        if (found) return found;
    }
    return undefined;
}

function exportedBy(top: ts.Statement, name: string): ts.Node | undefined {
    if (ts.isFunctionDeclaration(top)) return exported(top) && (isDefault(top) ? 'default' : top.name?.text) === name ? top : undefined;
    if (ts.isVariableStatement(top)) return exportedVariable(top, name);
    if (ts.isExportAssignment(top)) return name === 'default' && ts.isIdentifier(top.expression) ? bindingOf(top.expression)?.declaration : undefined;
    return ts.isExportDeclaration(top) ? exportListed(top, name) : undefined;
}

function exportedVariable(top: ts.VariableStatement, name: string): ts.Node | undefined {
    return exported(top) ? top.declarationList.declarations.find(d => ts.isIdentifier(d.name) && d.name.text === name) : undefined;
}

/** `export { local as name }` (not a re-export from another module). */
function exportListed(top: ts.ExportDeclaration, name: string): ts.Node | undefined {
    if (top.moduleSpecifier || !top.exportClause || !ts.isNamedExports(top.exportClause)) return undefined;
    const specifier = top.exportClause.elements.find(element => element.name.text === name);
    const local = specifier && (specifier.propertyName ?? specifier.name);
    return local && ts.isIdentifier(local) ? bindingOf(local)?.declaration : undefined;
}

function exported(node: ts.Statement): boolean {
    return ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some(m => m.kind === ts.SyntaxKind.ExportKeyword);
}

function isDefault(node: ts.Statement): boolean {
    return ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some(m => m.kind === ts.SyntaxKind.DefaultKeyword);
}
