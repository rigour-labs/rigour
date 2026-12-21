/**
 * Where a module's local name means something else: the lines of a JS/TS file inside a scope that declares the same
 * name again (a parameter, a local variable, a nested function or class, a catch binding). Inside such a scope
 * `path.startsWith(...)` is a call on that local, not on `node:path`.
 */
import ts from 'typescript';

type Scope = ts.Node;

/** Lines (1-based) where `name` is declared again in an inner scope, so a use there is not the module. */
export function shadowedLines(file: string, content: string, name: string): Set<number> {
    const lines = new Set<number>();
    if (!content.includes(name)) return lines;
    let source: ts.SourceFile;
    try {
        source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, scriptKind(file));
    } catch {
        return lines;
    }
    const scopes: Scope[] = [];
    const declares = (binding: ts.BindingName | undefined): boolean => {
        if (!binding) return false;
        if (ts.isIdentifier(binding)) return binding.text === name;
        return binding.elements.some(element => !ts.isOmittedExpression(element) && declares(element.name));
    };
    /** The scope a declaration belongs to: the function for `var`, the enclosing block otherwise. */
    const owner = (node: ts.Node, functionScoped: boolean): Scope | undefined => {
        for (let current = node.parent; current; current = current.parent) {
            if (ts.isFunctionLike(current)) return current;
            if (!functionScoped && (ts.isBlock(current) || ts.isForStatement(current) || ts.isForOfStatement(current) || ts.isForInStatement(current) || ts.isCaseBlock(current))) return current;
            if (ts.isSourceFile(current)) return undefined; // the module's own name is declared at the top
        }
        return undefined;
    };
    const visit = (node: ts.Node): void => {
        if (ts.isFunctionLike(node) && node.parameters.some(param => declares(param.name))) scopes.push(node);
        else if (ts.isVariableDeclaration(node) && declares(node.name) && !isRequireOf(node)) {
            const list = node.parent;
            const scope = owner(node, ts.isVariableDeclarationList(list) && !(list.flags & ts.NodeFlags.BlockScoped));
            if (scope) scopes.push(scope);
        } else if (ts.isCatchClause(node) && declares(node.variableDeclaration?.name)) scopes.push(node);
        else if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name?.text === name) {
            const scope = owner(node, false);
            if (scope) scopes.push(scope);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    for (const scope of scopes) {
        const start = source.getLineAndCharacterOfPosition(scope.getStart(source)).line + 1;
        const end = source.getLineAndCharacterOfPosition(scope.getEnd()).line + 1;
        for (let line = start; line <= end; line++) lines.add(line);
    }
    return lines;
}

/** `const path = require('path')`: the module itself, not a local that hides it. */
function isRequireOf(node: ts.VariableDeclaration): boolean {
    const init = node.initializer;
    return !!init && ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === 'require';
}

function scriptKind(file: string): ts.ScriptKind {
    if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
    if (/\.jsx$/i.test(file)) return ts.ScriptKind.JSX;
    if (/\.[cm]?ts$/i.test(file)) return ts.ScriptKind.TS;
    return ts.ScriptKind.JS;
}
