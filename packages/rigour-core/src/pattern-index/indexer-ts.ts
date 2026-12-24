/**
 * TypeScript and JavaScript, as the pattern index reads them, from the compiler's own tree: functions, hooks and
 * components, classes and their methods, types and constants, and what a CommonJS module puts on its `exports`.
 */
import ts from 'typescript';
import { isExported } from '../utils/export-modifier.js';
import { SourceText, type Declaration } from './source-text.js';
import type { PatternEntry, PatternType } from './types.js';

type Runs = ts.FunctionLikeDeclaration;
/** A declaration before it is known whether the module exports it. */
type Found = Omit<Declaration, 'exported'> & { exported?: boolean };

export function extractTsPatterns(source: SourceText, scriptKind: ts.ScriptKind, minNameLength: number): PatternEntry[] {
    const tree = ts.createSourceFile(source.file, source.text, ts.ScriptTarget.Latest, true, scriptKind);
    const found: Found[] = [];
    const exports = exportedNames(tree);
    const visit = (node: ts.Node) => {
        for (const entry of declared(node, tree)) {
            if (entry.name.length < minNameLength) continue;
            // At the top the module's own lists count too; deeper, only the word `export` (in a namespace).
            const given = (name: string) => (node.parent === tree ? exports.has(name) : isExported(node));
            found.push({ ...entry, exported: entry.container ? entry.exported !== false && given(entry.container) : entry.exported ?? given(entry.name) });
        }
        ts.forEachChild(node, visit);
    };
    visit(tree);
    return found.map(f => source.entry({ ...f, exported: !!f.exported }));
}

/** What a node declares: at most one entry, but for a class, which has its methods too. */
function declared(node: ts.Node, tree: ts.SourceFile): Found[] {
    if (ts.isClassLike(node)) return classAndMethods(node, tree);
    const one = declaredFunction(node, tree) ?? declaredVariable(node, tree) ?? declaredType(node, tree) ?? commonJs(node, tree);
    return one ? [one] : [];
}

function at(node: ts.Node, tree: ts.SourceFile): Pick<Found, 'start' | 'end' | 'description'> {
    return { start: node.getStart(tree), end: node.getEnd(), description: jsDoc(node, tree) };
}

function declaredFunction(node: ts.Node, tree: ts.SourceFile): Found | undefined {
    if (!ts.isFunctionDeclaration(node) || !node.name?.text) return undefined; // `function () {}` as a statement has an empty one
    return { type: detectFunctionType(node.name.text, node), name: node.name.text, ...at(node, tree), signature: signatureOf(node, tree), ...bodyOf(node, tree) };
}

function declaredVariable(node: ts.Node, tree: ts.SourceFile): Found | undefined {
    if (!ts.isVariableStatement(node)) return undefined;
    for (const decl of node.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
        const name = decl.name.text;
        const run = functionIn(decl.initializer);
        if (run) return { type: detectFunctionType(name, run), name, ...at(node, tree), signature: signatureOf(run, tree), ...bodyOf(run, tree) };
        // Constants: UPPER_CASE `const` declarations with a simple initialiser.
        const simple = ts.isStringLiteral(decl.initializer) || ts.isNumericLiteral(decl.initializer) || ts.isObjectLiteralExpression(decl.initializer);
        if (node.declarationList.flags & ts.NodeFlags.Const && name === name.toUpperCase() && simple) return { type: 'constant', name, ...at(node, tree), signature: '' };
    }
    return undefined;
}

const functionIn = (value: ts.Expression): Runs | undefined => (ts.isArrowFunction(value) || ts.isFunctionExpression(value) ? value : undefined);

function declaredType(node: ts.Node, tree: ts.SourceFile): Found | undefined {
    if (ts.isInterfaceDeclaration(node)) return { type: 'interface', name: node.name.text, ...at(node, tree), signature: interfaceSignature(node, tree) };
    if (ts.isTypeAliasDeclaration(node)) return { type: 'type', name: node.name.text, ...at(node, tree), signature: node.getText(tree).split('=')[0].trim() };
    if (ts.isEnumDeclaration(node)) return { type: 'enum', name: node.name.text, ...at(node, tree), signature: `enum ${node.name.text}` };
    return undefined;
}

/** `exports.name = function () {}`, `module.exports.name = ...` and `Type.prototype.name = ...`. */
function commonJs(node: ts.Node, tree: ts.SourceFile): Found | undefined {
    if (!ts.isExpressionStatement(node) || !ts.isBinaryExpression(node.expression) || node.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return undefined;
    const { left, right } = node.expression;
    const run = functionIn(right);
    if (!run || !ts.isPropertyAccessExpression(left)) return undefined;
    const name = left.name.text;
    const owner = left.expression.getText(tree);
    const entry = { ...at(node, tree), name, signature: signatureOf(run, tree), ...bodyOf(run, tree) };
    if (owner === 'exports' || owner === 'module.exports') return { ...entry, type: detectFunctionType(name, run), exported: true };
    return owner.endsWith('.prototype') ? { ...entry, type: 'method', container: owner.slice(0, -'.prototype'.length) } : undefined;
}

function classAndMethods(node: ts.ClassLikeDeclaration, tree: ts.SourceFile): Found[] {
    const variable = ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name) ? node.parent.name.text : undefined;
    const name = node.name?.text ?? variable;
    const found: Found[] = [];
    if (node.name && ts.isClassDeclaration(node)) found.push({ type: detectClassType(node.name.text, node), name: node.name.text, ...at(node, tree), signature: classSignature(node, tree) });
    if (!name) return found;
    return [...found, ...node.members.flatMap(member => method(member, name, tree))];
}

/** A method, or a member that holds a function (`onChange = () => ...`); not a promise of one. */
function method(member: ts.ClassElement, container: string, tree: ts.SourceFile): Found[] {
    const run = ts.isMethodDeclaration(member) ? member : ts.isPropertyDeclaration(member) && member.initializer ? functionIn(member.initializer) : undefined;
    if (!run?.body || !member.name || !(ts.isIdentifier(member.name) || ts.isPrivateIdentifier(member.name))) return [];
    const hidden = ts.isPrivateIdentifier(member.name) || !!(ts.getCombinedModifierFlags(member) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected));
    return [{ type: 'method', name: member.name.text.replace(/^#/, ''), container, ...at(member, tree), signature: signatureOf(run, tree), ...bodyOf(run, tree), exported: !hidden }];
}

/** The names a module gives out: by a modifier, in a list (`export { a }`, `module.exports = { a }`), or as its default. */
function exportedNames(tree: ts.SourceFile): Set<string> {
    return new Set(tree.statements.flatMap(node => {
        if (ts.isExportDeclaration(node)) return exportList(node);
        if (ts.isExportAssignment(node)) return ts.isIdentifier(node.expression) ? [node.expression.text] : [];
        if (ts.isExpressionStatement(node)) return commonJsExports(node.expression);
        return isExported(node) ? namesOf(node) : [];
    }));
}

function exportList({ moduleSpecifier, exportClause }: ts.ExportDeclaration): string[] {
    return !moduleSpecifier && exportClause && ts.isNamedExports(exportClause) ? exportClause.elements.map(e => (e.propertyName ?? e.name).text) : [];
}

function namesOf(node: ts.Statement): string[] {
    if (ts.isVariableStatement(node)) return node.declarationList.declarations.flatMap(d => (ts.isIdentifier(d.name) ? [d.name.text] : []));
    const { name } = node as ts.DeclarationStatement;
    return name && ts.isIdentifier(name) ? [name.text] : [];
}

/** `module.exports = { a, b: c }`, `module.exports = a`, `exports.a = a`. */
function commonJsExports(node: ts.Expression): string[] {
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !/^(module\.)?exports\b/.test(node.left.getText())) return [];
    if (ts.isIdentifier(node.right)) return [node.right.text];
    if (!ts.isObjectLiteralExpression(node.right)) return [];
    return node.right.properties.flatMap(p => (ts.isShorthandPropertyAssignment(p) ? [p.name.text] : ts.isPropertyAssignment(p) && ts.isIdentifier(p.initializer) ? [p.initializer.text] : []));
}

/** What a function runs, the names it takes and the names it declares, from the tree. */
function bodyOf(node: Runs, tree: ts.SourceFile): Pick<Found, 'body'> {
    if (!node.body) return {};
    const params: string[] = [];
    const locals: string[] = [];
    const names = (binding: ts.BindingName, into: string[]) => {
        if (ts.isIdentifier(binding)) into.push(binding.text);
        else for (const e of binding.elements) if (ts.isBindingElement(e)) names(e.name, into);
    };
    for (const p of node.parameters) names(p.name, params);
    const visit = (n: ts.Node) => {
        if (ts.isParameter(n) || ts.isVariableDeclaration(n)) names(n.name, locals);
        else if (ts.isFunctionDeclaration(n) && n.name) locals.push(n.name.text);
        ts.forEachChild(n, visit);
    };
    visit(node.body);
    const block = ts.isBlock(node.body) ? 1 : 0;
    return { body: { from: node.body.getStart(tree) + block, to: node.body.getEnd() - block, params, locals } };
}

function detectFunctionType(name: string, node: ts.Node): PatternType {
    // React hooks: useXxx
    if (name.startsWith('use') && name.length > 3 && name[3] === name[3].toUpperCase()) return 'hook';
    // React components: PascalCase returning JSX
    if (name[0] === name[0].toUpperCase() && containsJSX(node)) return 'component';
    if (name.includes('Middleware') || name.includes('middleware')) return 'middleware';
    if (name.includes('Handler') || name.includes('handler')) return 'handler';
    if (name.startsWith('create') || name.startsWith('make') || name.includes('Factory')) return 'factory';
    return 'function';
}

function detectClassType(name: string, node: ts.ClassDeclaration): PatternType {
    if (name.endsWith('Error') || name.endsWith('Exception')) return 'error';
    if (node.heritageClauses?.some(clause => clause.getText().includes('Component'))) return 'component';
    if (name.endsWith('Store') || name.endsWith('State')) return 'store';
    if (name.endsWith('Model') || name.endsWith('Entity')) return 'model';
    return 'class';
}

function signatureOf(node: Runs, tree: ts.SourceFile): string {
    const returned = node.type ? `: ${node.type.getText(tree)}` : '';
    return `(${node.parameters.map(p => p.getText(tree)).join(', ')})${returned}`;
}

function classSignature(node: ts.ClassDeclaration, tree: ts.SourceFile): string {
    return [`class ${node.name?.text}`, ...(node.heritageClauses ?? []).map(c => c.getText(tree))].join(' ');
}

function interfaceSignature(node: ts.InterfaceDeclaration, tree: ts.SourceFile): string {
    const generic = node.typeParameters ? `<${node.typeParameters.map(p => p.getText(tree)).join(', ')}>` : '';
    return `interface ${node.name.text}${generic}`;
}

function jsDoc(node: ts.Node, tree: ts.SourceFile): string {
    for (const tag of ts.getJSDocCommentsAndTags(node)) {
        if (!ts.isJSDoc(tag) || !tag.comment) continue;
        return typeof tag.comment === 'string' ? tag.comment : tag.comment.map(c => c.getText(tree)).join(' ');
    }
    return '';
}

function containsJSX(node: ts.Node): boolean {
    return ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node) || !!ts.forEachChild(node, containsJSX);
}
