/** New behaviour in JavaScript and TypeScript (new-behaviour.ts), found on the syntax tree. */
import ts from 'typescript';
import type { FileChange, Found, SignalKind } from './new-behaviour.js';

const LIMIT_NAME = /(?:max|min|limit|timeout|ttl|retr(?:y|ies)|attempts?|delay|interval|threshold|batch|cap|expir\w*|debounce|throttle)/i;
const CONSTANT = /^[A-Z][A-Z0-9_]+$/;

interface Tree { source: ts.SourceFile; change: FileChange; found: Found[] }

export function scriptSignals(change: FileChange, file: string): Found[] {
    const kind = /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const tree: Tree = { source: ts.createSourceFile(file, change.lines.join('\n'), ts.ScriptTarget.Latest, true, kind), change, found: [] };
    visit(tree, tree.source, undefined);
    return tree.found;
}

const lineOf = (tree: Tree, at: number): number => tree.source.getLineAndCharacterOfPosition(at).line + 1;

function add(tree: Tree, node: ts.Node, kind: SignalKind, text: string, within?: string): void {
    const line = lineOf(tree, node.getStart(tree.source));
    if (tree.change.added.has(line) && !tree.change.took(text) && !tree.change.renamed(line)) tree.found.push({ line, last: lineOf(tree, node.getEnd()), kind, ...(within ? { within } : {}) });
}

type Named = ts.FunctionLikeDeclaration | ts.ClassDeclaration;
const isNamed = (node: ts.Node): node is Named => ts.isClassDeclaration(node) || ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && !!node.body);

/** The name a function is known by, and the statement that declares it. */
function declared(node: Named): { name: string; holder: ts.Node } | undefined {
    if (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) return node.name ? { name: node.name.getText(), holder: node } : undefined;
    const variable = node.parent;
    if (!ts.isVariableDeclaration(variable) || !ts.isIdentifier(variable.name)) return undefined;
    return { name: variable.name.text, holder: variable.parent.parent };
}

function isPublic(holder: ts.Node, node: Named): boolean {
    const modifiers = ts.canHaveModifiers(holder) ? ts.getModifiers(holder) ?? [] : [];
    if (ts.isMethodDeclaration(node)) return !modifiers.some(m => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword) && !node.name.getText().startsWith('#') && ts.isClassDeclaration(node.parent);
    return modifiers.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
}

/** Whether the change made this function: its first line is new, and no line it took out declared the name. */
function isNew(tree: Tree, name: string, holder: ts.Node): boolean {
    const line = lineOf(tree, holder.getStart(tree.source));
    const nameLine = tree.change.lines.slice(line - 1, line + 2).findIndex(text => text.includes(name)) + line;
    return tree.change.added.has(nameLine) && !tree.change.renamed(nameLine) && !['function ', 'const ', 'let ', 'class ', 'async '].some(before => tree.change.took(`${before}${name}`));
}

function visit(tree: Tree, node: ts.Node, within: string | undefined): void {
    if (isNamed(node)) {
        const at = declared(node);
        if (at && isNew(tree, at.name, at.holder)) return newFunction(tree, node, at);
        return ts.forEachChild(node, child => visit(tree, child, at?.name ?? within));
    }
    signalAt(tree, node, within);
    ts.forEachChild(node, child => visit(tree, child, within));
}

/** A new function is one behaviour: its own when others can call it, else when something in it decides. */
function newFunction(tree: Tree, node: Named, at: { name: string; holder: ts.Node }): void {
    const line = lineOf(tree, at.holder.getStart(tree.source));
    const last = lineOf(tree, at.holder.getEnd());
    const inside: Tree = { ...tree, found: [] };
    ts.forEachChild(node, child => visit(inside, child, undefined));
    if (isPublic(at.holder, node)) tree.found.push({ line, last, kind: 'public function' });
    else if (inside.found.some(f => f.kind !== 'default')) tree.found.push({ line, last, kind: inside.found[0].kind });
}

function signalAt(tree: Tree, node: ts.Node, within: string | undefined): void {
    if (ts.isIfStatement(node)) return ifAt(tree, node, within);
    if (ts.isConditionalExpression(node)) return choiceAt(tree, node, within);
    if (ts.isCaseClause(node)) return add(tree, node, 'condition', `case ${node.expression.getText()}`, within);
    if (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) return limitAt(tree, node, within);
    if (ts.isParameter(node) || ts.isBinaryExpression(node)) return defaultAt(tree, node, within);
    if (ts.isPropertyAccessExpression(node) && node.expression.getText() === 'process.env') return add(tree, node, 'flag', node.getText(), within);
    if (ts.isCallExpression(node)) callAt(tree, node, within);
}

function ifAt(tree: Tree, node: ts.IfStatement, within: string | undefined): void {
    const partsTakenOut = () => partsOf(node.expression).every(part => tree.change.tested(part.getText()));
    if (onlySays(node.thenStatement) || namesOld(tree, node.expression) || partsTakenOut()) return;
    add(tree, node, leaves(node.thenStatement) ? 'early return' : 'condition', `if (${node.expression.getText()})`, within);
}

/** `busy ? [] : next()`: nothing when it holds, so it is a skip. `job ? job.id : undefined` only keeps the types straight. */
function choiceAt(tree: Tree, node: ts.ConditionalExpression, within: string | undefined): void {
    if (within && isEmpty(node.whenTrue) && !isEmpty(node.whenFalse) && !ts.isSpreadElement(node.parent.parent)) add(tree, node, 'condition', node.getText(), within);
}

/** A branch that only writes a log line changes what is printed for the developer, not what the code does. */
function onlySays(node: ts.Statement): boolean {
    const only = ts.isBlock(node) ? (node.statements.length === 1 ? node.statements[0] : undefined) : node;
    return !!only && ts.isExpressionStatement(only) && ts.isCallExpression(only.expression) && /^(?:console\.\w+|(?:this\.)?(?:log|logger|debug|progress)(?:\.\w+)?)$/i.test(only.expression.expression.getText());
}

/** `if (isEmpty)` where the change only gave an old condition that name. */
function namesOld(tree: Tree, node: ts.Expression): boolean {
    const name = ts.isPrefixUnaryExpression(node) ? node.operand : node;
    if (!ts.isIdentifier(name)) return false;
    const means = new RegExp(`\\b(?:const|let)\\s+${name.text.replace(/\$/g, '\\$')}\\s*=\\s*(.+?);?\\s*$`);
    const value = tree.change.lines.map(line => means.exec(line)?.[1]).find(Boolean);
    return !!value && tree.change.tested(value);
}

/** The parts of a condition joined by `&&` and `||`; none for a condition of one part. */
function partsOf(node: ts.Expression): ts.Expression[] {
    const parts = (at: ts.Expression): ts.Expression[] => {
        const inner = ts.isParenthesizedExpression(at) ? at.expression : at;
        const joins = ts.isBinaryExpression(inner) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(inner.operatorToken.kind);
        return joins ? [...parts(inner.left), ...parts(inner.right)] : [inner];
    };
    const all = parts(node);
    return all.length > 1 ? all : [node.parent as ts.Expression];
}

const isEmpty = (node: ts.Expression): boolean => /^(?:\[\]|\{\}|null|undefined|false|0)$/.test(node.getText());

/** A default with a value in it. An empty one (`''`, `[]`, `{}`, `0`, `false`) only keeps the types straight. */
const saysSomething = (node: ts.Expression): boolean => (ts.isStringLiteral(node) && node.text !== '') || (isNumber(node) && node.getText() !== '0') || node.kind === ts.SyntaxKind.TrueKeyword;

/** Whether a branch ends what it is in: a return, a throw, the next turn of a loop. */
function leaves(node: ts.Statement): boolean {
    const last = ts.isBlock(node) ? node.statements.at(-1) : node;
    return !!last && (ts.isReturnStatement(last) || ts.isThrowStatement(last) || ts.isContinueStatement(last) || ts.isBreakStatement(last));
}

/** A number, or one worked out from numbers (`5 * 60_000`). */
function isNumber(node: ts.Expression): boolean {
    if (ts.isNumericLiteral(node)) return true;
    return ts.isBinaryExpression(node) && isNumber(node.left) && isNumber(node.right);
}

function limitAt(tree: Tree, node: ts.VariableDeclaration | ts.PropertyAssignment, within: string | undefined): void {
    const name = node.name.getText();
    if (node.initializer && isNumber(node.initializer) && (LIMIT_NAME.test(name) || (CONSTANT.test(name) && ts.isVariableDeclaration(node)))) add(tree, node, 'limit', node.getText(), within);
}

/** A parameter's default, or `x ?? 'main'`. */
function defaultAt(tree: Tree, node: ts.ParameterDeclaration | ts.BinaryExpression, within: string | undefined): void {
    const given = ts.isParameter(node) ? node.initializer : node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ? node.right : undefined;
    if (given && saysSomething(given)) add(tree, node, 'default', node.getText(), within);
}

function callAt(tree: Tree, node: ts.CallExpression, within: string | undefined): void {
    const called = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
    const name = called.getText();
    const first = node.arguments[0];
    const text = node.getText();
    const at = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node;
    if (/^(?:option|addOption|requiredOption)$/.test(name) && first && /['"`]-/.test(first.getText())) add(tree, at, 'flag', first.getText(), within);
    else if (name === 'timeout' && first && isNumber(first)) add(tree, at, 'limit', text, within);
    else if (name === 'filter' && within && first && (ts.isArrowFunction(first) || ts.isIdentifier(first)) && first.getText() !== 'Boolean' && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name.text === 'length')) add(tree, at, 'filter', text.slice(text.lastIndexOf('.filter')), within);
}
