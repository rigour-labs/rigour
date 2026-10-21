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
    if (ts.isForOfStatement(scope) || ts.isForInStatement(scope) || ts.isForStatement(scope)) {
        return scope.initializer && ts.isVariableDeclarationList(scope.initializer) ? variableIn(scope.initializer, text) : undefined;
    }
    if (ts.isCatchClause(scope)) return scope.variableDeclaration && named(scope.variableDeclaration, text) ? scope.variableDeclaration : undefined;
    if (ts.isBlock(scope) || ts.isSourceFile(scope) || ts.isModuleBlock(scope) || ts.isCaseClause(scope) || ts.isDefaultClause(scope)) {
        for (const statement of scope.statements) {
            const found = statementDeclares(statement, text);
            if (found) return found;
        }
    }
    return undefined;
}

function statementDeclares(statement: ts.Statement, text: string): ts.Node | undefined {
    if (ts.isVariableStatement(statement)) return variableIn(statement.declarationList, text);
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name?.text === text) return statement;
    if (!ts.isImportDeclaration(statement) || !statement.importClause) return undefined;
    const clause = statement.importClause;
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

function isDeclarationName(node: ts.Identifier): boolean {
    const parent = node.parent;
    return ((ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent) || ts.isFunctionDeclaration(parent)
        || ts.isClassDeclaration(parent) || ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)) && parent.name === node)
        || (ts.isImportSpecifier(parent) && parent.propertyName === node);
}

/** `x.rows` or `{ rows: 1 }`: a property called the same, not a use of the variable. */
export function isPropertyName(node: ts.Identifier): boolean {
    const parent = node.parent;
    return (ts.isPropertyAccessExpression(parent) && parent.name === node) || ((ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent)
        || ts.isPropertyDeclaration(parent) || ts.isMethodDeclaration(parent) || ts.isMethodSignature(parent) || ts.isExportSpecifier(parent)) && parent.name === node)
        || (ts.isExportSpecifier(parent) && parent.propertyName === node) || ts.isQualifiedName(parent);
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
