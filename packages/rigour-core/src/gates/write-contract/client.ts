/**
 * The supabase-js client a `.from(…)` is called on, traced back to where it was made (the same file or a relative
 * import): `createClient(url, key, { db: { schema } })`, and `.schema('s')` on it. Its schema is what an unqualified
 * table name means: known (a name), not traced (undefined: the table is matched by name), or set from a value that
 * is not literal (null: the table cannot be known).
 */
import ts from 'typescript';
import { declarationOf, functionOf, isConst, packageOf, returnsOf } from './functions.js';
import { unwrapExpression } from './rows.js';
import { bindingOf } from './scope.js';
import type { Flow } from './shape.js';

export interface Client {
    schema: string | undefined | null;
    /** Made by a supabase-js (or @supabase/ssr) client factory. */
    supabase: boolean;
}

const FACTORIES = new Set(['createClient', 'createBrowserClient', 'createServerClient']);
const MAX_DEPTH = 8;
const UNTRACED: Client = { schema: undefined, supabase: false };

export function clientOf(target: ts.Expression, flow: Flow, depth = 0): Client {
    const node = unwrapExpression(target);
    if (depth > MAX_DEPTH) return UNTRACED;
    if (ts.isAwaitExpression(node)) return clientOf(node.expression, flow, depth + 1);
    if (ts.isIdentifier(node)) {
        const declaration = declarationOf(node, flow);
        const initializer = declaration && ts.isVariableDeclaration(declaration) && isConst(declaration) ? declaration.initializer : undefined;
        return initializer ? clientOf(initializer, flow, depth + 1) : UNTRACED;
    }
    return ts.isCallExpression(node) ? callClient(node, flow, depth) : UNTRACED;
}

function callClient(call: ts.CallExpression, flow: Flow, depth: number): Client {
    const callee = unwrapExpression(call.expression);
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'schema') {
        const [arg] = call.arguments;
        return { schema: arg && ts.isStringLiteralLike(arg) ? arg.text : null, supabase: clientOf(callee.expression, flow, depth + 1).supabase };
    }
    if (ts.isIdentifier(callee) && FACTORIES.has(callee.text)) {
        const declaration = bindingOf(callee)?.declaration;
        return { schema: optionsSchema(call.arguments[2], flow), supabase: !!declaration && /^@supabase\//.test(packageOf(declaration) ?? '') };
    }
    const fn = functionOf(callee, flow);
    const returns = fn && returnsOf(fn);
    if (!returns) return UNTRACED;
    const clients = returns.map(returned => clientOf(returned, flow, depth + 1));
    const agreed = clients.every(client => client.schema === clients[0].schema);
    return { schema: agreed ? clients[0].schema : undefined, supabase: clients.some(client => client.supabase) };
}

/** The `db.schema` a client is created with: `public` when the options do not set one. */
function optionsSchema(options: ts.Expression | undefined, flow: Flow): string | null {
    if (!options) return 'public';
    let node = unwrapExpression(options);
    if (ts.isIdentifier(node)) {
        const declaration = declarationOf(node, flow);
        const initializer = declaration && ts.isVariableDeclaration(declaration) && isConst(declaration) ? declaration.initializer : undefined;
        if (!initializer) return null;
        node = unwrapExpression(initializer);
    }
    const db = ts.isObjectLiteralExpression(node) ? literalProperty(node, 'db') : null;
    if (db === undefined) return 'public';
    const schema = db && ts.isObjectLiteralExpression(db) ? literalProperty(db, 'schema') : null;
    if (schema === undefined) return 'public';
    return schema && ts.isStringLiteralLike(schema) ? schema.text : null;
}

/** A property's value; undefined when the literal does not set it, null when it cannot be read (a spread, a shorthand). */
function literalProperty(object: ts.ObjectLiteralExpression, key: string): ts.Expression | undefined | null {
    let found: ts.Expression | undefined | null;
    for (const property of object.properties) {
        if (ts.isSpreadAssignment(property)) return null;
        const name = property.name && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) ? property.name.text : undefined;
        if (name !== key) continue;
        found = ts.isPropertyAssignment(property) ? unwrapExpression(property.initializer) : null;
    }
    return found;
}
