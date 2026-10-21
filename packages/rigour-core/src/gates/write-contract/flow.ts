/**
 * The rows a value holds, followed through the code that builds them (bounded; see shape.ts): object literals and
 * the functions that return them, shape-preserving array transforms, chunk and group helpers, loops that push, and
 * parameters back to the arguments their callers pass. Anything else is unknown, and the write is not judged.
 */
import ts from 'typescript';
import { callSites, iterated, type Site } from './call-sites.js';
import { declarationOf, functionOf, isConst, packageOf, returnsOf, type FunctionNode } from './functions.js';
import { mutatedRow, rowVariants, unwrapExpression } from './rows.js';
import { bindingOf, isReadOnly, usesOf, type Binding } from './scope.js';
import { arrayOf, either, elementOf, hop, manyOf, nested, oneRow, step, type Env, type Flow, type Shape } from './shape.js';

/** Array methods whose result holds the receiver's elements, unchanged. */
const PRESERVING = new Set(['filter', 'slice', 'toSorted', 'toReversed']);
const LODASH = /^lodash(-es)?(\/(chunk|groupBy))?$|^lodash\.(chunk|groupby)$/;

export function shapeOf(expression: ts.Expression, flow: Flow): Shape | undefined {
    const node = unwrapExpression(expression);
    step(flow, node);
    if (ts.isObjectLiteralExpression(node)) {
        const variants = rowVariants(node, spread => shapeOf(spread, flow));
        return variants && oneRow(variants);
    }
    if (ts.isArrayLiteralExpression(node)) return arrayOf(node.elements.map(element => (ts.isSpreadElement(element) ? elementOf(shapeOf(element.expression, flow)) : shapeOf(element, flow))));
    if (ts.isConditionalExpression(node)) return either([shapeOf(node.whenTrue, flow), shapeOf(node.whenFalse, flow)]);
    if (ts.isAwaitExpression(node)) return shapeOf(node.expression, flow);
    if (ts.isCallExpression(node)) return callShape(node, flow);
    return ts.isIdentifier(node) ? identifierShape(node, flow) : undefined;
}

function callShape(call: ts.CallExpression, flow: Flow): Shape | undefined {
    if (call.arguments.some(ts.isSpreadElement)) return undefined;
    const helper = lodashHelper(call.expression);
    if (helper) return call.arguments[0] ? nested(shapeOf(call.arguments[0], flow), helper === 'groupBy') : undefined;
    if (!ts.isPropertyAccessExpression(call.expression)) return functionCall(call, flow);
    const method = call.expression.name.text;
    const receiver = call.expression.expression;
    const [first, second] = call.arguments;
    if (ts.isIdentifier(receiver) && receiver.text === 'Object' && method === 'values') return first ? valuesOf(shapeOf(first, flow)) : undefined;
    if (ts.isIdentifier(receiver) && receiver.text === 'Array' && method === 'from') return second ? manyOf([callbackShape(second, first, flow)]) : first && shapeOf(first, flow);
    if (method === 'map') return manyOf([callbackShape(first, receiver, flow)]);
    if (method === 'flatMap') return manyOf([elementOf(callbackShape(first, receiver, flow))]);
    if (method === 'concat') return concatShape(receiver, call.arguments, flow);
    if (!PRESERVING.has(method) && !(method === 'flat' && !first)) return functionCall(call, flow);
    const shape = shapeOf(receiver, flow);
    if (!shape || shape.depth === 0 || shape.record) return undefined;
    return method === 'flat' ? flatten(shape) : shape;
}

/** A call of a function the flow can read: the shapes it returns, its parameters bound to this call's arguments. */
function functionCall(call: ts.CallExpression, flow: Flow): Shape | undefined {
    const fn = functionOf(call.expression, flow);
    const returns = fn && returnsOf(fn);
    if (!fn || !returns) return undefined;
    const env = new Map(flow.env);
    fn.parameters.forEach((parameter, i) => env.set(parameter, { argument: call.arguments[i], env: flow.env }));
    return either(returns.map(returned => shapeOf(returned, { ...flow, env })));
}

/** What a callback returns for one element of `array` (its first parameter bound to that element). */
function callbackShape(callback: ts.Expression | undefined, array: ts.Expression | undefined, flow: Flow): Shape | undefined {
    const fn = callback && functionOf(callback, flow);
    const returns = fn && returnsOf(fn);
    if (!fn || !returns) return undefined;
    const env = new Map(flow.env);
    if (fn.parameters[0] && array) env.set(fn.parameters[0], { element: array, env: flow.env });
    return either(returns.map(returned => shapeOf(returned, { ...flow, env })));
}

function concatShape(receiver: ts.Expression, args: readonly ts.Expression[], flow: Flow): Shape | undefined {
    const base = shapeOf(receiver, flow);
    if (!base || base.depth === 0 || base.record) return undefined;
    const parts = args.map(arg => {
        const shape = shapeOf(arg, flow);
        return shape?.depth === base.depth ? elementOf(shape) : shape;
    });
    return arrayOf([elementOf(base), ...parts]);
}

function valuesOf(shape: Shape | undefined): Shape | undefined {
    return shape?.record ? { alternatives: shape.alternatives, depth: shape.depth } : undefined;
}

/** `.flat()`: an array of arrays as one array; anything shallower is unknown. */
function flatten(shape: Shape): Shape | undefined {
    return shape.depth > 1 ? { alternatives: shape.alternatives, depth: shape.depth - 1 } : undefined;
}

/** `chunk(rows, n)` or `groupBy(rows, f)` from lodash (`_.chunk`, `import { chunk } from 'lodash'`, `import chunk from 'lodash/chunk'`). */
function lodashHelper(callee: ts.Expression): 'chunk' | 'groupBy' | undefined {
    const node = unwrapExpression(callee);
    const root = ts.isPropertyAccessExpression(node) ? node.expression : node;
    const declaration = ts.isIdentifier(root) ? bindingOf(root)?.declaration : undefined;
    const pkg = declaration && packageOf(declaration);
    if (!declaration || !pkg || !LODASH.test(pkg)) return undefined;
    const name = ts.isPropertyAccessExpression(node) ? node.name.text
        : ts.isImportSpecifier(declaration) ? (declaration.propertyName ?? declaration.name).text
            : pkg.split(/[/.]/).pop();
    return name === 'chunk' ? 'chunk' : name?.toLowerCase() === 'groupby' ? 'groupBy' : undefined;
}

function identifierShape(name: ts.Identifier, flow: Flow): Shape | undefined {
    const binding = bindingOf(name);
    const declaration = binding?.declaration;
    if (!binding || !declaration) return undefined;
    if (ts.isParameter(declaration)) return parameterShape(declaration, name, binding, flow);
    if (ts.isVariableDeclaration(declaration)) return variableShape(declaration, name, binding, flow);
    if (!ts.isImportSpecifier(declaration) && !ts.isImportClause(declaration)) return undefined;
    const target = declarationOf(name, flow);
    return target && ts.isVariableDeclaration(target) && isConst(target) && target.initializer ? shapeOf(target.initializer, flow) : undefined;
}

function variableShape(declaration: ts.VariableDeclaration, traced: ts.Identifier, binding: Binding, flow: Flow): Shape | undefined {
    const loop = declaration.parent.parent;
    if (ts.isForOfStatement(loop)) return untouched(binding, traced) ? elementOf(shapeOf(loop.expression, flow)) : undefined;
    const initializer = declaration.initializer && unwrapExpression(declaration.initializer);
    if (!initializer) return undefined;
    if (ts.isArrayLiteralExpression(initializer) && initializer.elements.length === 0) return pushedShape(binding, traced, flow);
    if (ts.isObjectLiteralExpression(initializer)) {
        const variants = mutatedRow(declaration, binding, traced, spread => shapeOf(spread, flow));
        return variants && oneRow(variants);
    }
    return isConst(declaration) && untouched(binding, traced) ? shapeOf(initializer, flow) : undefined;
}

/** `const rows = []` filled by `rows.push(…)` (in a loop or not): any number of what each push adds. */
function pushedShape(binding: Binding, traced: ts.Identifier, flow: Flow): Shape | undefined {
    const added: (Shape | undefined)[] = [];
    for (const use of usesOf(binding, traced.text)) {
        if (use === traced || isReadOnly(use)) continue;
        const access = use.parent;
        const call = access.parent;
        if (!ts.isPropertyAccessExpression(access) || access.name.text !== 'push' || !ts.isCallExpression(call) || call.expression !== access) return undefined;
        for (const arg of call.arguments) added.push(ts.isSpreadElement(arg) ? elementOf(shapeOf(arg.expression, flow)) : shapeOf(arg, flow));
    }
    return manyOf(added);
}

/** A parameter: the argument this call bound it to, an element of the array its callback iterates, or every call site's argument. */
function parameterShape(parameter: ts.ParameterDeclaration, traced: ts.Identifier, binding: Binding, flow: Flow): Shape | undefined {
    if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken || !untouched(binding, traced)) return undefined;
    const bound = flow.env.get(parameter);
    if (bound) return siteShape(bound, { ...flow, env: bound.env });
    const fn = parameter.parent as FunctionNode;
    const index = fn.parameters.indexOf(parameter);
    const array = !ts.isFunctionDeclaration(fn) ? iterated(fn) : undefined;
    if (array) return index === 0 ? elementOf(shapeOf(array, flow)) : undefined;
    if (!ts.isFunctionDeclaration(fn) && !ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return undefined;
    const fresh: Flow = { ...hop(flow), env: new Map() as Env };
    const sites = callSites(fn, index, fresh);
    return sites && either(sites.map(site => siteShape(site, fresh)));
}

function siteShape(site: Site, flow: Flow): Shape | undefined {
    if ('element' in site) return elementOf(shapeOf(site.element, flow));
    return site.argument ? shapeOf(site.argument, flow) : undefined;
}

/** Nothing but this use and reads can change what the binding holds. */
function untouched(binding: Binding, traced: ts.Identifier): boolean {
    return usesOf(binding, traced.text).every(use => use === traced || isReadOnly(use));
}
