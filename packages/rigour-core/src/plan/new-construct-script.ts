/** New locks, shared state, caches, retries, timers and background work in JavaScript and TypeScript (new-construct.ts), on the syntax tree. */
import ts from 'typescript';
import type { FileChange, Found } from './new-behaviour.js';
import { ATTEMPT, CACHE_NAME, type ConstructKind } from './new-construct.js';

export interface Tree { source: ts.SourceFile; change: FileChange; found: Found[] }

export const lineOf = (tree: Tree, at: number): number => tree.source.getLineAndCharacterOfPosition(at).line + 1;

const MADE: Array<[ConstructKind, RegExp]> = [
    ['lock', /^(?:Mutex|Semaphore|RWLock|ReadWriteLock|AsyncLock)$/],
    ['background work', /^(?:Worker|SharedWorker|Piscina)$/],
    ['timer', /^(?:CronJob|Cron)$/],
    ['cache', /^(?:LRUCache|LRU|QuickLRU|TTLCache|NodeCache)$/],
    ['shared state', /^AsyncLocalStorage$/],
];
const CALLED: Array<[ConstructKind, RegExp]> = [
    ['timer', /^(?:(?:globalThis|window|self)\.)?set(?:Timeout|Interval|Immediate)$|^\w*cron\.schedule$/i],
    ['lock', /(?:^|\.)locks\.request$|^(?:proper)?lockfile\.lock(?:Sync)?$/i],
];
/** Helpers that act on the function they are given; without one, `retry()` is a button's own. */
const GIVEN_WORK: Array<[ConstructKind, RegExp]> = [
    ['cache', /^(?:_\.)?(?:memoize(?:One)?|unstable_cache)$/],
    ['retry', /^(?:pRetry|asyncRetry|retry|withRetr(?:y|ies)|retryWithBackoff|backOff)$/],
    ['timer', /^(?:_\.)?(?:debounce|throttle)$/],
];
const CONTAINERS = new Set(['Map', 'Set', 'WeakMap', 'WeakSet', 'Array']);
const CHANGES = new Set(['set', 'add', 'push', 'unshift', 'delete', 'clear', 'pop', 'shift', 'splice', 'fill', 'sort']);

function push(tree: Tree, node: ts.Node, kind: ConstructKind, more: Pick<Found, 'within' | 'names'>): void {
    const line = lineOf(tree, node.getStart(tree.source));
    if (tree.change.added.has(line) && !tree.change.renamed(line)) tree.found.push({ line, last: lineOf(tree, node.getEnd()), kind, ...(more.within ? { within: more.within } : {}), ...(more.names ? { names: more.names } : {}) });
}

const kindIn = (table: Array<[ConstructKind, RegExp]>, name: string): ConstructKind | undefined => table.find(([, pattern]) => pattern.test(name))?.[0];
const lastName = (node: ts.Expression): string => (ts.isPropertyAccessExpression(node) ? node.name.text : node.getText());

export function constructAt(tree: Tree, node: ts.Node, within: string | undefined): void {
    if (ts.isNewExpression(node) || ts.isCallExpression(node)) return madeAt(tree, node, within);
    if (ts.isVariableStatement(node) && ts.isSourceFile(node.parent)) return node.declarationList.declarations.forEach(at => moduleStateAt(tree, at));
    if (ts.isPropertyDeclaration(node) || (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)) return fieldAt(tree, node, within);
    if ((ts.isForStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node)) && !tree.change.took(headOf(node)) && triesAgain(node)) push(tree, node, 'retry', { within });
}

function madeAt(tree: Tree, node: ts.NewExpression | ts.CallExpression, within: string | undefined): void {
    const name = ts.isNewExpression(node) ? lastName(node.expression) : node.expression.getText();
    const work = node.arguments?.[0];
    const givenWork = !!work && (ts.isArrowFunction(work) || ts.isFunctionExpression(work) || ts.isIdentifier(work));
    const kind = ts.isNewExpression(node) ? kindIn(MADE, name) : kindIn(CALLED, name) ?? (givenWork ? kindIn(GIVEN_WORK, name) : undefined);
    const short = /\w+$/.exec(name)?.[0];
    if (!kind || tree.change.had(new RegExp(String.raw`(?<!import .*)\b${short}\b`))) return;
    const given = ts.isVariableDeclaration(node.parent) || ts.isPropertyDeclaration(node.parent) ? node.parent.name.getText() : undefined;
    push(tree, node, kind, { within, ...(given ? { names: [given] } : {}) });
}

const bare = (node: ts.Expression | undefined): ts.Expression | undefined => (node && (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)) ? bare(node.expression) : node);

function isContainer(node: ts.Expression | undefined): boolean {
    const value = bare(node);
    return !!value && (ts.isArrayLiteralExpression(value) || ts.isObjectLiteralExpression(value) || (ts.isNewExpression(value) && CONTAINERS.has(value.expression.getText())));
}

/** A variable of the module that a function changes: given a new value, or what it holds changed. */
function moduleStateAt(tree: Tree, at: ts.VariableDeclaration): void {
    if (!ts.isIdentifier(at.name)) return;
    const name = at.name.text;
    if (tree.change.had(new RegExp(String.raw`\b(?:const|let|var)\s+${name.replace(/\$/g, '\\$')}\b`))) return;
    const constant = (at.parent.flags & ts.NodeFlags.Const) !== 0;
    if ((!constant || isContainer(at.initializer)) && changedInFunction(tree.source, name, false)) push(tree, at, CACHE_NAME.test(name) ? 'cache' : 'shared state', { names: [name] });
}

/** A class's own container that its code changes, and one on an object that is called a cache. */
function fieldAt(tree: Tree, node: ts.PropertyDeclaration | ts.BinaryExpression, within: string | undefined): void {
    const field = ts.isPropertyDeclaration(node) ? node.name.getText() : /^this\.([\w$#]+)$/.exec(node.left.getText())?.[1];
    const value = bare(ts.isPropertyDeclaration(node) ? node.initializer : node.right);
    if (!field || !value || !isContainer(value)) return;
    const empty = !(ts.isArrayLiteralExpression(value) && value.elements.length) && !(ts.isObjectLiteralExpression(value) && value.properties.length);
    if (tree.change.had(new RegExp(String.raw`(?:^|[\s.])${field.replace(/\$/g, '\\$')}\s*[=:]`))) return;
    const ofClass = ts.isPropertyDeclaration(node) && ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.StaticKeyword);
    if (CACHE_NAME.test(field) && empty) push(tree, node, 'cache', { within, names: [field] });
    else if (ofClass && new RegExp(String.raw`\.${field.replace(/\$/g, '\\$')}(?:\.(?:${[...CHANGES].join('|')})\(|\[[^\]]+\]\s*=(?!=))`).test(tree.source.text)) push(tree, node, 'shared state', { names: [field] });
}

/** The variable a changed place belongs to: `seen` in `seen.byId[id].at`. */
function rootOf(node: ts.Expression): string | undefined {
    let at: ts.Node = node;
    while (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at) || ts.isNonNullExpression(at)) at = at.expression;
    return ts.isIdentifier(at) ? at.text : undefined;
}

const assigns = (kind: ts.SyntaxKind): boolean => kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
const counts = (node: ts.Node): node is ts.PrefixUnaryExpression | ts.PostfixUnaryExpression => (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator);

function changes(node: ts.Node, name: string): boolean {
    if (ts.isBinaryExpression(node)) return assigns(node.operatorToken.kind) && rootOf(node.left) === name;
    if (counts(node)) return rootOf(node.operand) === name;
    if (ts.isDeleteExpression(node)) return rootOf(node.expression) === name;
    if (!ts.isCallExpression(node)) return false;
    if (node.expression.getText() === 'Object.assign') return !!node.arguments[0] && rootOf(node.arguments[0]) === name;
    return ts.isPropertyAccessExpression(node.expression) && CHANGES.has(node.expression.name.text) && rootOf(node.expression.expression) === name;
}

/** Whether a function has a `name` of its own: a parameter, or a variable anywhere in it. */
function bindsIn(node: ts.Node, name: string): boolean {
    if ((ts.isParameter(node) || ts.isVariableDeclaration(node)) && new RegExp(String.raw`(?<![\w$.])${name.replace(/\$/g, '\\$')}(?![\w$])`).test(node.name.getText())) return true;
    return !!ts.forEachChild(node, child => bindsIn(child, name) || undefined);
}

function changedInFunction(node: ts.Node, name: string, inside: boolean): boolean {
    if (ts.isFunctionLike(node) && bindsIn(node, name)) return false;
    if (inside && changes(node, name)) return true;
    return !!ts.forEachChild(node, child => changedInFunction(child, name, inside || ts.isFunctionLike(node)) || undefined);
}

type Loop = ts.ForStatement | ts.WhileStatement | ts.DoStatement;
const headOf = (node: Loop): string => (ts.isForStatement(node) ? node.getText().slice(0, node.statement.getStart() - node.getStart()).trim() : `while (${node.expression.getText()})`);

/** Whether something below `node`, in the same function, is what `is` looks for. */
const holds = (node: ts.Node, is: (at: ts.Node) => boolean): boolean => is(node) || !!ts.forEachChild(node, child => (!ts.isFunctionLike(child) && holds(child, is)) || undefined);
const leaves = (at: ts.Node): boolean => ts.isReturnStatement(at) || ts.isBreakStatement(at);

/** A loop that does one thing until it works: counted as tries, or left from inside its `try`, or waiting between. One that tries another thing each time is none. */
function triesAgain(node: Loop): boolean {
    const caught: ts.TryStatement[] = [];
    holds(node.statement, at => { if (ts.isTryStatement(at) && at.catchClause) caught.push(at); return false; });
    const waits = /\b(?:setTimeout|sleep|delay|wait)\(/.test(node.statement.getText());
    if (ATTEMPT.test(headOf(node))) return caught.length > 0 || waits || holds(node.statement, leaves);
    const counter = ts.isForStatement(node) && node.initializer ? /^(?:let|var)?\s*([\w$]+)/.exec(node.initializer.getText())?.[1] : undefined;
    const same = (at: ts.TryStatement) => !counter || !holds(at.tryBlock, inside => ts.isIdentifier(inside) && inside.text === counter);
    return caught.length > 0 && caught.every(same) && (waits || caught.some(at => holds(at.tryBlock, leaves)));
}
