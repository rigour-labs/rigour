/**
 * The rows a value holds, followed through the code that builds them (bounded; see shape.ts): object literals and
 * the functions that return them, shape-preserving array transforms, chunk and group helpers, loops that push, and
 * parameters back to the arguments their callers pass. Anything else is unknown, and the write is not judged.
 */
import ts from 'typescript';
import { callSites, iterated, type Site } from './call-sites.js';
import { filtered } from './filters.js';
import { declarationOf, functionOf, isConst, returnsOf, type FunctionNode } from './functions.js';
import { lodashHelper } from './lodash.js';
import { mutatedRow, rowVariants, unwrapExpression, type RowContext } from './rows.js';
import { bindingOf, isReadOnly, usesOf, type Binding } from './scope.js';
import { arrayOf, either, elementOf, hop, manyOf, nested, oneRow, optional, step, type Env, type Flow, type Shape } from './shape.js';

/** Array methods whose result holds the receiver's elements, unchanged. */
const PRESERVING = new Set(['slice', 'toSorted', 'toReversed']);

export function shapeOf(expression: ts.Expression, flow: Flow): Shape | undefined {
    const node = unwrapExpression(expression);
    step(flow, node);
    if (ts.isObjectLiteralExpression(node)) return rowsOf(rowVariants(node, rowContext(flow)));
    if (ts.isArrayLiteralExpression(node)) return arrayOf(node.elements.map(element => (ts.isSpreadElement(element) ? elementOf(shapeOf(element.expression, flow)) : shapeOf(element, flow))));
    if (ts.isConditionalExpression(node)) return either([shapeOf(node.whenTrue, flow), shapeOf(node.whenFalse, flow)]);
    if (ts.isAwaitExpression(node)) return shapeOf(node.expression, flow);
    if (ts.isCallExpression(node)) return callShape(node, flow);
    return ts.isIdentifier(node) ? identifierShape(node, flow) : undefined;
}

function rowContext(flow: Flow): RowContext {
    return { resolve: spread => shapeOf(spread, flow), optional: (keys, node) => optional(flow, keys, node) };
}

function rowsOf(variants: ReturnType<typeof rowVariants>): Shape | undefined {
    return variants && oneRow(variants);
}

function callShape(call: ts.CallExpression, flow: Flow): Shape | undefined {
    if (call.arguments.some(ts.isSpreadElement)) return undefined;
    const helper = lodashHelper(call.expression);
    if (helper) return call.arguments[0] ? nested(shapeOf(call.arguments[0], flow), helper === 'groupBy') : undefined;
    const callee = call.expression;
    if (!ts.isPropertyAccessExpression(callee)) return functionCall(call, flow);
    const global = ts.isIdentifier(callee.expression) ? globalShape(callee.expression.text, callee.name.text, call.arguments, flow) : null;
    return global !== null ? global : methodShape(call, callee, flow);
}

/** `Object.values(groups)` and `Array.from(items, fn)`; null when the call is neither. */
function globalShape(object: string, method: string, args: readonly ts.Expression[], flow: Flow): Shape | undefined | null {
    const [first, second] = args;
    if (object === 'Object' && method === 'values') {
        const shape = first && shapeOf(first, flow);
        return shape?.record ? { alternatives: shape.alternatives, depth: shape.depth } : undefined;
    }
    if (object !== 'Array' || method !== 'from') return null;
    return second ? manyOf([callbackShape(second, first, flow)]) : first && shapeOf(first, flow);
}

/** Array methods that make a new array from the receiver, by what they need. */
const METHODS: Record<string, (receiver: ts.Expression, args: readonly ts.Expression[], flow: Flow) => Shape | undefined> = {
    map: (receiver, [callback], flow) => manyOf([callbackShape(callback, receiver, flow)]),
    flatMap: (receiver, [callback], flow) => manyOf([elementOf(callbackShape(callback, receiver, flow))]),
    filter: (receiver, [predicate], flow) => filtered(shapeOf(receiver, flow), predicate, flow),
    concat: (receiver, args, flow) => concatShape(receiver, args, flow),
};

function methodShape(call: ts.CallExpression, callee: ts.PropertyAccessExpression, flow: Flow): Shape | undefined {
    const method = callee.name.text;
    const receiver = callee.expression;
    if (Object.hasOwn(METHODS, method)) return METHODS[method](receiver, call.arguments, flow);
    const flat = method === 'flat' && call.arguments.length === 0;
    if (!PRESERVING.has(method) && !flat) return functionCall(call, flow);
    const shape = shapeOf(receiver, flow);
    if (!shape || shape.depth === 0 || shape.record) return undefined;
    return flat ? flatten(shape) : shape;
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

/** `.flat()`: an array of arrays as one array; anything shallower is unknown. */
function flatten(shape: Shape): Shape | undefined {
    return shape.depth > 1 ? { alternatives: shape.alternatives, depth: shape.depth - 1 } : undefined;
}

function identifierShape(name: ts.Identifier, flow: Flow): Shape | undefined {
    const binding = bindingOf(name);
    const declaration = binding?.declaration;
    if (!binding || !declaration) return undefined;
    if (ts.isParameter(declaration)) return parameterShape(declaration, name, binding, flow);
    if (ts.isVariableDeclaration(declaration)) return variableShape(declaration, name, binding, flow);
    return ts.isImportSpecifier(declaration) || ts.isImportClause(declaration) ? importedShape(name, flow) : undefined;
}

/** A `const` another module exports. */
function importedShape(name: ts.Identifier, flow: Flow): Shape | undefined {
    const target = declarationOf(name, flow);
    return target && ts.isVariableDeclaration(target) && isConst(target) && target.initializer ? shapeOf(target.initializer, flow) : undefined;
}

function variableShape(declaration: ts.VariableDeclaration, traced: ts.Identifier, binding: Binding, flow: Flow): Shape | undefined {
    const loop = declaration.parent.parent;
    if (ts.isForOfStatement(loop)) return untouched(binding, traced) ? elementOf(shapeOf(loop.expression, flow)) : undefined;
    const initializer = declaration.initializer && unwrapExpression(declaration.initializer);
    if (!initializer) return undefined;
    if (ts.isArrayLiteralExpression(initializer) && initializer.elements.length === 0) return pushedShape(binding, traced, flow);
    if (ts.isObjectLiteralExpression(initializer)) return rowsOf(mutatedRow(declaration, binding, traced, rowContext(flow)));
    return isConst(declaration) && untouched(binding, traced) ? shapeOf(initializer, flow) : undefined;
}

/** `const rows = []` filled by `rows.push(…)` (in a loop or not): any number of what each push adds. */
function pushedShape(binding: Binding, traced: ts.Identifier, flow: Flow): Shape | undefined {
    const added: (Shape | undefined)[] = [];
    for (const use of usesOf(binding, traced.text)) {
        if (use === traced || isReadOnly(use)) continue;
        const call = pushCall(use);
        if (!call) return undefined;
        for (const arg of call.arguments) added.push(ts.isSpreadElement(arg) ? elementOf(shapeOf(arg.expression, flow)) : shapeOf(arg, flow));
    }
    return manyOf(added);
}

function pushCall(use: ts.Identifier): ts.CallExpression | undefined {
    const access = use.parent;
    const call = access.parent;
    return ts.isPropertyAccessExpression(access) && access.name.text === 'push' && ts.isCallExpression(call) && call.expression === access ? call : undefined;
}

/** A parameter: the argument this call bound it to, an element of the array its callback iterates, or every call site's argument. */
function parameterShape(parameter: ts.ParameterDeclaration, traced: ts.Identifier, binding: Binding, flow: Flow): Shape | undefined {
    if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken || !untouched(binding, traced)) return undefined;
    const bound = flow.env.get(parameter);
    if (bound) return siteShape(bound, { ...flow, env: bound.env });
    const fn = parameter.parent;
    if (!ts.isFunctionDeclaration(fn) && !ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return undefined;
    return callerShape(fn, fn.parameters.indexOf(parameter), flow);
}

/** What callers pass: an element of the array an inline callback iterates, or every call's argument. */
function callerShape(fn: FunctionNode, index: number, flow: Flow): Shape | undefined {
    const array = !ts.isFunctionDeclaration(fn) ? iterated(fn) : undefined;
    if (array) return index === 0 ? elementOf(shapeOf(array, flow)) : undefined;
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
