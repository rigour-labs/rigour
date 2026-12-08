/**
 * One row as an object literal says it: each key it sends, and its value when that is a literal. A key a spread adds
 * only sometimes (`...(cond ? { k } : {})`, `...(cond && { k })`) or an `if (cond) row.k = …` sets makes two
 * variants of the row, with and without it; a key set in every branch of an if/else or a switch with a default is
 * always set. A computed key, or a spread of something the flow cannot read, makes the row unknown (undefined).
 */
import ts from 'typescript';
import { LimitReached, type Shape } from './shape.js';
import { isAssigned, isReadOnly, usesOf, type Binding } from './scope.js';
import { narrowed } from './guards.js';

/** `undefined`: the key is named (supabase-js makes it a column) but its value is not sent. */
export type Value = { kind: 'string' | 'number'; text: string } | { kind: 'other' } | { kind: 'undefined' };
/** One row: each key it sends, and its value when that is a literal. */
export type Row = Map<string, Value>;

/** What reading a row needs from the flow: what a spread's operand holds, and where to say a key was made optional. */
export interface RowContext {
    resolve: (expression: ts.Expression) => Shape | undefined;
    optional: (keys: string[], node: ts.Node) => void;
}

const MAX_VARIANTS = 32;

export function spanLines(node: ts.Node, source: ts.SourceFile): number[] {
    const first = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const last = source.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
    return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

export function unwrapExpression(node: ts.Expression): ts.Expression {
    let current = node;
    while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isNonNullExpression(current) || ts.isTypeAssertionExpression(current)) {
        current = current.expression;
    }
    return current;
}

/** The variants of the row an object literal builds. */
export function rowVariants(object: ts.ObjectLiteralExpression, context: RowContext): Row[] | undefined {
    let variants: Row[] = [new Map()];
    for (const property of object.properties) {
        const parts = ts.isSpreadAssignment(property) ? spreadVariants(property.expression, context) : propertyPart(property);
        if (!parts) return undefined;
        variants = combine(variants, parts);
    }
    return variants;
}

/** A local row built as a literal and then given keys (`row.k = …`, in every branch or not) before it is used. */
export function mutatedRow(declaration: ts.VariableDeclaration, binding: Binding, traced: ts.Identifier, context: RowContext): Row[] | undefined {
    const literal = declaration.initializer && unwrapExpression(declaration.initializer);
    if (!literal || !ts.isObjectLiteralExpression(literal) || !ts.isIdentifier(declaration.name)) return undefined;
    const sets = assignments(usesOf(binding, declaration.name.text), traced);
    const block = declaration.parent.parent.parent;
    if (!sets || [...sets.values()].some(statements => [...statements.keys()].some(statement => !onlyBranches(statement, block)))) return undefined;
    let variants = rowVariants(literal, context);
    for (const [key, statements] of sets) variants = variants && withAssigned(variants, key, statements, declaration, context);
    return variants;
}

/** The variants once a key is assigned: always (set on every branch), or only on some paths (with and without it). */
function withAssigned(variants: Row[], key: string, statements: Map<ts.Statement, Row>, declaration: ts.VariableDeclaration, context: RowContext): Row[] {
    const always = followingStatements(declaration).some(statement => alwaysRuns(statement, new Set(statements.keys())));
    if (!always) context.optional([key], [...statements.keys()][0]);
    return combine(variants, [...distinct([...statements.values()]), ...(always ? [] : [new Map()])]);
}

/** Each key the uses set (`row.k = v;`), by statement; undefined when a use does anything but set a key or read. */
function assignments(uses: ts.Identifier[], traced: ts.Identifier): Map<string, Map<ts.Statement, Row>> | undefined {
    const sets = new Map<string, Map<ts.Statement, Row>>();
    for (const use of uses) {
        if (use === traced) continue;
        const set = assignedKey(use);
        if (!set && !isReadOnly(use)) return undefined;
        if (set) sets.set(set.key, (sets.get(set.key) ?? new Map()).set(set.statement, set.row));
    }
    return sets;
}

/** Between the statement and the declaration's block there are only blocks, ifs and switches (no loop, try or function). */
function onlyBranches(statement: ts.Statement, block: ts.Node): boolean {
    for (let node: ts.Node = statement.parent; node !== block; node = node.parent) {
        if (!node || !isBranching(node)) return false;
        if (ts.isIfStatement(node) && narrowed(node.expression) === 'unknown') return false;
    }
    return true;
}

function isBranching(node: ts.Node): boolean {
    return ts.isBlock(node) || ts.isIfStatement(node) || ts.isSwitchStatement(node) || ts.isCaseBlock(node) || ts.isCaseClause(node) || ts.isDefaultClause(node);
}

/** The statements after the declaration in its block: the ones that run whenever it does, unless they branch. */
function followingStatements(declaration: ts.VariableDeclaration): readonly ts.Statement[] {
    const statement = declaration.parent.parent;
    const block = statement.parent;
    if (!ts.isBlock(block) && !ts.isSourceFile(block)) return [];
    return block.statements.slice(block.statements.indexOf(statement as ts.Statement) + 1);
}

/** The statement always runs one of these assignments: it is one, a block holding one, or branches that all do. */
function alwaysRuns(statement: ts.Statement, sets: Set<ts.Statement>): boolean {
    if (sets.has(statement)) return true;
    if (ts.isBlock(statement)) return statement.statements.some(inner => alwaysRuns(inner, sets));
    if (ts.isIfStatement(statement)) return ifAlwaysRuns(statement, sets);
    if (!ts.isSwitchStatement(statement)) return false;
    const clauses = statement.caseBlock.clauses;
    return clauses.some(ts.isDefaultClause) && clauses.every(clause => clause.statements.length === 0 || clause.statements.some(inner => alwaysRuns(inner, sets)));
}

/** Both branches assign it, or a guard earlier has settled which branch runs and that one does. */
function ifAlwaysRuns(statement: ts.IfStatement, sets: Set<ts.Statement>): boolean {
    const settled = narrowed(statement.expression);
    const branch = settled === true ? statement.thenStatement : settled === false ? statement.elseStatement : undefined;
    if (settled === true || settled === false) return !!branch && alwaysRuns(branch, sets);
    return !!statement.elseStatement && alwaysRuns(statement.thenStatement, sets) && alwaysRuns(statement.elseStatement, sets);
}

function distinct(rows: Row[]): Row[] {
    const seen = new Map(rows.map(row => [JSON.stringify([...row]), row]));
    return [...seen.values()];
}

function propertyPart(property: ts.ObjectLiteralElementLike): Row[] | undefined {
    if (ts.isShorthandPropertyAssignment(property)) return [new Map([[property.name.text, { kind: 'other' }]])];
    if (!ts.isPropertyAssignment(property) || !(ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name))) return undefined;
    return [new Map([[property.name.text, valueOf(unwrapExpression(property.initializer))]])];
}

/** What a spread can add: each branch of a conditional, nothing for a falsy operand, or the rows of what it names. */
function spreadVariants(expression: ts.Expression, context: RowContext): Row[] | undefined {
    const node = unwrapExpression(expression);
    if (ts.isObjectLiteralExpression(node)) return rowVariants(node, context);
    const branching = branchesOf(node);
    if (branching) return settledBranch(branching, node, context);
    if (isNothing(node)) return [new Map()];
    const shape = context.resolve(node);
    return shape && shape.depth === 0 ? shape.alternatives.flat() : undefined;
}

/** `c ? a : b` or `c && a`: the condition, and what each outcome spreads (undefined: nothing). */
function branchesOf(node: ts.Expression): { condition: ts.Expression; branches: [ts.Expression, ts.Expression | undefined] } | undefined {
    if (ts.isConditionalExpression(node)) return { condition: node.condition, branches: [node.whenTrue, node.whenFalse] };
    const and = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
    return and ? { condition: node.left, branches: [node.right, undefined] } : undefined;
}

/** The branch an earlier guard settles, or either one; a guard this cannot read makes the row unknown. */
function settledBranch(branching: NonNullable<ReturnType<typeof branchesOf>>, node: ts.Node, context: RowContext): Row[] | undefined {
    const settled = narrowed(branching.condition);
    if (settled === 'unknown') return undefined;
    if (settled === undefined) return eitherBranch(branching.branches, node, context);
    const branch = branching.branches[settled ? 0 : 1];
    return branch ? spreadVariants(branch, context) : [new Map()];
}

/** A spread of one branch or the other (undefined: nothing): the keys only some branches set are optional. */
function eitherBranch(branches: (ts.Expression | undefined)[], node: ts.Node, context: RowContext): Row[] | undefined {
    const parts = branches.map(branch => (branch ? spreadVariants(branch, context) : [new Map()]));
    if (parts.some(part => !part)) return undefined;
    const variants = (parts as Row[][]).flat();
    const keys = new Set(variants.flatMap(row => [...row.keys()]));
    context.optional([...keys].filter(key => variants.some(row => row.get(key) === undefined || row.get(key)!.kind === 'undefined')), node);
    return variants;
}

function isNothing(node: ts.Expression): boolean {
    return node.kind === ts.SyntaxKind.NullKeyword || node.kind === ts.SyntaxKind.FalseKeyword || (ts.isIdentifier(node) && node.text === 'undefined');
}

/** Every variant so far with each of the parts laid over it (a later key wins). */
function combine(variants: Row[], parts: Row[]): Row[] {
    const combined = variants.flatMap(variant => parts.map(part => new Map([...variant, ...part])));
    if (combined.length > MAX_VARIANTS) throw new LimitReached();
    return combined;
}

/** `row.k = v;` as a statement of its own: the key and value it sets. */
function assignedKey(use: ts.Identifier): { key: string; row: Row; statement: ts.Statement } | undefined {
    const access = use.parent;
    if (!ts.isPropertyAccessExpression(access) || access.expression !== use || !isAssigned(access)) return undefined;
    const assignment = access.parent;
    if (!ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isExpressionStatement(assignment.parent)) return undefined;
    const key = access.name.text;
    return { key, row: new Map([[key, valueOf(unwrapExpression(assignment.right))]]), statement: assignment.parent };
}

function valueOf(node: ts.Expression): Value {
    if (ts.isIdentifier(node) && node.text === 'undefined') return { kind: 'undefined' };
    if (ts.isStringLiteralLike(node)) return { kind: 'string', text: node.text };
    if (ts.isNumericLiteral(node)) return { kind: 'number', text: node.text };
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand)) return { kind: 'number', text: `-${node.operand.text}` };
    return { kind: 'other' };
}
