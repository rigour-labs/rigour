/**
 * Lexical lookups the row flow needs, without a type checker: the declaration a name refers to (walking out through
 * the scopes that enclose it), and every other place that declaration is used.
 */
import ts from 'typescript';

export interface Binding {
    /** The declaring node: a variable, parameter, function, or import. */
    declaration: ts.Node;
    /** The node whose subtree holds every use of it. */
    scope: ts.Node;
}

export function bindingOf(name: ts.Identifier): Binding | undefined {
    for (let scope: ts.Node | undefined = name.parent; scope; scope = scope.parent) {
        const declaration = declaredIn(scope, name.text);
        if (declaration) return { declaration, scope };
    }
    return undefined;
}

/** Every identifier in the binding's scope that refers to it, other than its own declaration. */
export function usesOf(binding: Binding, text: string): ts.Identifier[] {
    const uses: ts.Identifier[] = [];
    const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node) && node.text === text && !isPropertyName(node) && !isDeclarationName(node) && bindingOf(node)?.declaration === binding.declaration) uses.push(node);
        ts.forEachChild(node, visit);
    };
    visit(binding.scope);
    return uses;
}

function declaredIn(scope: ts.Node, text: string): ts.Node | undefined {
    if (ts.isFunctionLike(scope)) return scope.parameters.find(p => ts.isIdentifier(p.name) && p.name.text === text);
    if (ts.isForOfStatement(scope) || ts.isForInStatement(scope) || ts.isForStatement(scope)) return loopDeclares(scope.initializer, text);
    if (ts.isCatchClause(scope)) return scope.variableDeclaration && named(scope.variableDeclaration, text) ? scope.variableDeclaration : undefined;
    return statementsOf(scope)?.map(statement => statementDeclares(statement, text)).find(found => found !== undefined);
}

function loopDeclares(initializer: ts.ForInitializer | undefined, text: string): ts.Node | undefined {
    return initializer && ts.isVariableDeclarationList(initializer) ? variableIn(initializer, text) : undefined;
}

function statementsOf(scope: ts.Node): readonly ts.Statement[] | undefined {
    const holds = ts.isBlock(scope) || ts.isSourceFile(scope) || ts.isModuleBlock(scope) || ts.isCaseClause(scope) || ts.isDefaultClause(scope);
    return holds ? scope.statements : undefined;
}

function statementDeclares(statement: ts.Statement, text: string): ts.Node | undefined {
    if (ts.isVariableStatement(statement)) return variableIn(statement.declarationList, text);
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name?.text === text) return statement;
    return ts.isImportDeclaration(statement) && statement.importClause ? importDeclares(statement.importClause, text) : undefined;
}

function importDeclares(clause: ts.ImportClause, text: string): ts.Node | undefined {
    if (clause.name?.text === text) return clause;
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) return bindings.name.text === text ? bindings : undefined;
    return bindings?.elements.find(element => element.name.text === text);
}

function variableIn(list: ts.VariableDeclarationList, text: string): ts.Node | undefined {
    for (const declaration of list.declarations) {
        if (ts.isIdentifier(declaration.name)) {
            if (declaration.name.text === text) return declaration;
        } else if (bindsName(declaration.name, text)) {
            // A destructured name: found, but never something the flow can read.
            return declaration.name;
        }
    }
    return undefined;
}

function bindsName(pattern: ts.BindingPattern, text: string): boolean {
    return pattern.elements.some(element => !ts.isOmittedExpression(element) && (ts.isIdentifier(element.name) ? element.name.text === text : bindsName(element.name, text)));
}

function named(declaration: ts.VariableDeclaration, text: string): boolean {
    return ts.isIdentifier(declaration.name) ? declaration.name.text === text : bindsName(declaration.name, text);
}

const DECLARES: ((node: ts.Node) => boolean)[] = [ts.isVariableDeclaration, ts.isParameter, ts.isBindingElement, ts.isFunctionDeclaration, ts.isClassDeclaration, ts.isImportSpecifier, ts.isImportClause, ts.isNamespaceImport];

function isDeclarationName(node: ts.Identifier): boolean {
    const parent = node.parent as ts.Node & { name?: ts.Node };
    if (ts.isImportSpecifier(parent) && parent.propertyName === node) return true;
    return parent.name === node && DECLARES.some(is => is(parent));
}

const NAMED: ((node: ts.Node) => boolean)[] = [ts.isPropertyAccessExpression, ts.isPropertyAssignment, ts.isPropertySignature, ts.isPropertyDeclaration, ts.isMethodDeclaration, ts.isMethodSignature, ts.isExportSpecifier];

/** `x.rows`, `{ rows: 1 }` or `export { rows as r }`: a property called the same, not a use of the variable. */
function isPropertyName(node: ts.Identifier): boolean {
    const parent = node.parent as ts.Node & { name?: ts.Node };
    if (ts.isQualifiedName(parent) || (ts.isExportSpecifier(parent) && parent.propertyName === node)) return true;
    return parent.name === node && NAMED.some(is => is(parent));
}

/** Array and object methods that read their receiver without changing it. */
const READS = new Set(['map', 'filter', 'slice', 'some', 'every', 'find', 'findIndex', 'includes', 'indexOf', 'join', 'concat', 'flatMap', 'toSorted', 'toReversed', 'at', 'keys', 'values', 'entries']);

/** A use that cannot change what the value holds: a property read (`.length`), or a call of a method that only reads. */
export function isReadOnly(use: ts.Identifier): boolean {
    const access = use.parent;
    if (!ts.isPropertyAccessExpression(access) || access.expression !== use) return false;
    const outer = access.parent;
    if (ts.isCallExpression(outer) && outer.expression === access) return READS.has(access.name.text);
    return !isAssigned(access);
}

/** The target of `=`, `+=`, `++` or `delete`. */
export function isAssigned(node: ts.Expression): boolean {
    const parent = node.parent;
    if (ts.isBinaryExpression(parent) && parent.left === node) return parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
    return ts.isDeleteExpression(parent) || ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
        && (parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken));
}
