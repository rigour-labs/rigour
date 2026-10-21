/**
 * The supabase-js client a `.from(…)` is called on, traced back to where it was made (the same file, a relative
 * import or a tsconfig alias): `createClient(url, key, { db: { schema } })`, and `.schema('s')` on it. Its schema is
 * what an unqualified table name means: known (a name), not traced (undefined: the table is matched by name), or set
 * from a value that is not literal (null: the table cannot be known).
 */
import ts from 'typescript';
import { constInitializer, declarationOf, functionOf, packageOf, returnsOf } from './functions.js';
import { unwrapExpression } from './rows.js';
import { bindingOf } from './scope.js';
import type { Flow } from './shape.js';

export interface Client {
    schema: string | undefined | null;
    /** Traced to a client factory (supabase's or another's). */
    traced: boolean;
    /** Made by a supabase-js (or @supabase/ssr) client factory. */
    supabase: boolean;
}

const FACTORIES = new Set(['createClient', 'createBrowserClient', 'createServerClient']);
const MAX_DEPTH = 8;
const UNTRACED: Client = { schema: undefined, traced: false, supabase: false };

export function clientOf(target: ts.Expression, flow: Flow, depth = 0): Client {
    const node = unwrapExpression(target);
    if (depth > MAX_DEPTH) return UNTRACED;
    if (ts.isAwaitExpression(node)) return clientOf(node.expression, flow, depth + 1);
    if (ts.isIdentifier(node)) {
        const declaration = declarationOf(node, flow);
        const initializer = declaration && constInitializer(declaration);
        return initializer ? clientOf(initializer, flow, depth + 1) : UNTRACED;
    }
    return ts.isCallExpression(node) ? callClient(node, flow, depth) : UNTRACED;
}

function callClient(call: ts.CallExpression, flow: Flow, depth: number): Client {
    const callee = unwrapExpression(call.expression);
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'schema') return withSchema(call, clientOf(callee.expression, flow, depth + 1));
    if (ts.isIdentifier(callee) && FACTORIES.has(callee.text)) return factoryClient(call, callee, flow);
    const fn = functionOf(callee, flow);
    const returns = fn && returnsOf(fn);
    return returns ? agreed(returns.map(returned => clientOf(returned, flow, depth + 1))) : UNTRACED;
}

/** `.schema('s')` on a client: that schema, or null when it is not literal. */
function withSchema(call: ts.CallExpression, client: Client): Client {
    const [arg] = call.arguments;
    return { ...client, schema: arg && ts.isStringLiteralLike(arg) ? arg.text : null };
}

function factoryClient(call: ts.CallExpression, callee: ts.Identifier, flow: Flow): Client {
    const declaration = bindingOf(callee)?.declaration;
    const supabase = !!declaration && /^@supabase\//.test(packageOf(declaration) ?? '');
    return { schema: optionsSchema(call.arguments[2], flow), traced: true, supabase };
}

/** What a factory returning one of several clients makes: their schema when they agree. */
function agreed(clients: Client[]): Client {
    const schema = clients.every(client => client.schema === clients[0].schema) ? clients[0].schema : undefined;
    return { schema, traced: clients.every(client => client.traced), supabase: clients.some(client => client.supabase) };
}

/** The `db.schema` a client is created with: `public` when the options do not set one. */
function optionsSchema(options: ts.Expression | undefined, flow: Flow): string | null {
    if (!options) return 'public';
    const node = literalOptions(unwrapExpression(options), flow);
    const db = node ? literalProperty(node, 'db') : null;
    if (db === undefined) return 'public';
    const schema = db && ts.isObjectLiteralExpression(db) ? literalProperty(db, 'schema') : null;
    if (schema === undefined) return 'public';
    return schema && ts.isStringLiteralLike(schema) ? schema.text : null;
}

/** The options as an object literal, written in place or in a `const`. */
function literalOptions(node: ts.Expression, flow: Flow): ts.ObjectLiteralExpression | undefined {
    const declaration = ts.isIdentifier(node) ? declarationOf(node, flow) : undefined;
    const value = declaration ? constInitializer(declaration) : node;
    return value && ts.isObjectLiteralExpression(value) ? value : undefined;
}

/** A property's value; undefined when the literal does not set it, null when it cannot be read (a spread, a shorthand). */
function literalProperty(object: ts.ObjectLiteralExpression, key: string): ts.Expression | undefined | null {
    let found: ts.Expression | undefined | null;
    for (const property of object.properties) {
        if (ts.isSpreadAssignment(property)) return null;
        if (propertyKey(property) === key) found = ts.isPropertyAssignment(property) ? unwrapExpression(property.initializer) : null;
    }
    return found;
}

function propertyKey(property: ts.ObjectLiteralElementLike): string | undefined {
    const name = property.name;
    return name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) ? name.text : undefined;
}
