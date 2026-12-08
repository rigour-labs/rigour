/**
 * The keys a `.filter(…)` predicate looks at. A filter can drop exactly the rows that lack a key it tests, so after
 * one that tests a key only some rows set, whether rows have that key is unknown. A predicate whose element escapes
 * (passed to a function, spread) could test anything: unknown.
 */
import ts from 'typescript';
import { functionOf } from './functions.js';
import type { Row } from './rows.js';
import { bindingOf, usesOf } from './scope.js';
import type { Flow, Shape } from './shape.js';

/** The rows after the filter: the same, unless the predicate tests a key only some of them set. */
export function filtered(shape: Shape | undefined, predicate: ts.Expression | undefined, flow: Flow): Shape | undefined {
    if (!shape || shape.depth === 0 || shape.record) return undefined;
    const keys = predicate && keysTested(predicate, flow);
    if (!keys) return undefined;
    return [...keys].some(key => shape.alternatives.some(rows => sometimes(rows, key))) ? undefined : shape;
}

function sometimes(rows: Row[], key: string): boolean {
    const has = (row: Row) => row.has(key) && row.get(key)!.kind !== 'undefined';
    return rows.some(has) && !rows.every(has);
}

function keysTested(predicate: ts.Expression, flow: Flow): Set<string> | undefined {
    const fn = functionOf(predicate, flow);
    const element = fn?.parameters[0];
    if (!fn) return undefined;
    if (!element) return new Set();
    if (ts.isObjectBindingPattern(element.name)) return patternKeys(element.name);
    if (!ts.isIdentifier(element.name)) return undefined;
    const binding = bindingOf(element.name);
    const keys = new Set<string>();
    for (const use of binding ? usesOf(binding, element.name.text) : []) {
        const key = keyAt(use);
        if (key === undefined) return undefined;
        keys.add(key);
    }
    return keys;
}

/** `({ a, b: c }) => …`: the keys it destructures; a rest element sees every key. */
function patternKeys(pattern: ts.ObjectBindingPattern): Set<string> | undefined {
    if (pattern.elements.some(element => element.dotDotDotToken)) return undefined;
    const names = pattern.elements.map(element => element.propertyName ?? element.name);
    return names.every(name => ts.isIdentifier(name) || ts.isStringLiteralLike(name)) ? new Set(names.map(name => (name as ts.Identifier).text)) : undefined;
}

/** `row.k`, `row['k']`, `'k' in row`: the key; undefined for any other use of the element. */
function keyAt(use: ts.Identifier): string | undefined {
    const parent = use.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === use) return parent.name.text;
    if (ts.isElementAccessExpression(parent) && parent.expression === use && ts.isStringLiteralLike(parent.argumentExpression)) return parent.argumentExpression.text;
    const isIn = ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.InKeyword && parent.right === use;
    return isIn && ts.isStringLiteralLike(parent.left) ? parent.left.text : undefined;
}
