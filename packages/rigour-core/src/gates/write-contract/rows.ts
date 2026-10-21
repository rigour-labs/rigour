/**
 * One row as an object literal says it: each key it sends, and its value when that is a literal. A key a spread adds
 * only sometimes (`...(cond ? { k } : {})`, `...(cond && { k })`) or an `if (cond) row.k = …` sets makes two
 * variants of the row, with and without it. A computed key, or a spread of something the flow cannot read, makes the
 * row unknown (undefined).
 */
import ts from 'typescript';
import { LimitReached, type Shape } from './shape.js';
import { isAssigned, isReadOnly, usesOf, type Binding } from './scope.js';

export type Value = { kind: 'string' | 'number'; text: string } | { kind: 'other' };
/** One row: each key it sends, and its value when that is a literal. */
export type Row = Map<string, Value>;

/** Keys a part of a literal sets, or removes (`k: undefined`, null here). */
type Part = Map<string, Value | null>;

/** Reads what a spread's operand holds, when it is not written in place. */
export type Resolve = (expression: ts.Expression) => Shape | undefined;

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

/** The variants of the row an object literal builds. A key set to `undefined` is not sent. */
export function rowVariants(object: ts.ObjectLiteralExpression, resolve: Resolve): Row[] | undefined {
    let variants: Row[] = [new Map()];
    for (const property of object.properties) {
        const parts = ts.isSpreadAssignment(property) ? spreadVariants(property.expression, resolve) : propertyPart(property);
        if (!parts) return undefined;
        variants = combine(variants, parts);
    }
    return variants;
}

/** A local row built as a literal and then given keys (`row.k = …`, conditionally or not) before it is used. */
export function mutatedRow(declaration: ts.VariableDeclaration, binding: Binding, traced: ts.Identifier, resolve: Resolve): Row[] | undefined {
    const literal = declaration.initializer && unwrapExpression(declaration.initializer);
    if (!literal || !ts.isObjectLiteralExpression(literal) || !ts.isIdentifier(declaration.name)) return undefined;
    let variants = rowVariants(literal, resolve);
    for (const use of usesOf(binding, declaration.name.text)) {
        if (variants && use !== traced) variants = afterUse(variants, use, declaration);
    }
    return variants;
}

/** The variants after one use of the row: a key it sets, nothing for a read, unknown for anything else. */
function afterUse(variants: Row[], use: ts.Identifier, declaration: ts.VariableDeclaration): Row[] | undefined {
    const set = assignedKey(use);
    if (set) return combine(variants, unconditional(set.statement, declaration) ? [set.row] : [set.row, new Map()]);
    return isReadOnly(use) ? variants : undefined;
}

function propertyPart(property: ts.ObjectLiteralElementLike): Part[] | undefined {
    if (ts.isShorthandPropertyAssignment(property)) return [new Map([[property.name.text, { kind: 'other' }]])];
    if (!ts.isPropertyAssignment(property) || !(ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name))) return undefined;
    const value = unwrapExpression(property.initializer);
    const key = property.name.text;
    return [new Map([[key, ts.isIdentifier(value) && value.text === 'undefined' ? null : valueOf(value)]])];
}

/** What a spread can add: each branch of a conditional, nothing for a falsy operand, or the rows of what it names. */
function spreadVariants(expression: ts.Expression, resolve: Resolve): Row[] | undefined {
    const node = unwrapExpression(expression);
    if (ts.isObjectLiteralExpression(node)) return rowVariants(node, resolve);
    if (ts.isConditionalExpression(node)) return both(spreadVariants(node.whenTrue, resolve), spreadVariants(node.whenFalse, resolve));
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return both(spreadVariants(node.right, resolve), [new Map()]);
    if (isNothing(node)) return [new Map()];
    const shape = resolve(node);
    return shape && shape.depth === 0 ? shape.alternatives.flat() : undefined;
}

function both(a: Row[] | undefined, b: Row[] | undefined): Row[] | undefined {
    return a && b ? [...a, ...b] : undefined;
}

function isNothing(node: ts.Expression): boolean {
    return node.kind === ts.SyntaxKind.NullKeyword || node.kind === ts.SyntaxKind.FalseKeyword || (ts.isIdentifier(node) && node.text === 'undefined');
}

/** Every variant so far with each of the parts laid over it, in order (a later key wins; `undefined` removes one). */
function combine(variants: Row[], parts: Part[]): Row[] {
    const combined = variants.flatMap(variant => parts.map(part => {
        const row: Row = new Map(variant);
        for (const [key, value] of part) {
            if (value === null) row.delete(key);
            else row.set(key, value);
        }
        return row;
    }));
    if (combined.length > MAX_VARIANTS) throw new LimitReached();
    return combined;
}

/** `row.k = v;` as a statement of its own: the key and value it sets. */
function assignedKey(use: ts.Identifier): { row: Row; statement: ts.Statement } | undefined {
    const access = use.parent;
    if (!ts.isPropertyAccessExpression(access) || access.expression !== use || !isAssigned(access)) return undefined;
    const assignment = access.parent;
    if (!ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isExpressionStatement(assignment.parent)) return undefined;
    return { row: new Map([[access.name.text, valueOf(unwrapExpression(assignment.right))]]), statement: assignment.parent };
}

/** The statement runs whenever the declaration does: both are in the same block. */
function unconditional(statement: ts.Statement, declaration: ts.VariableDeclaration): boolean {
    return statement.parent === declaration.parent.parent.parent;
}

function valueOf(node: ts.Expression): Value {
    if (ts.isStringLiteralLike(node)) return { kind: 'string', text: node.text };
    if (ts.isNumericLiteral(node)) return { kind: 'number', text: node.text };
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand)) return { kind: 'number', text: `-${node.operand.text}` };
    return { kind: 'other' };
}
