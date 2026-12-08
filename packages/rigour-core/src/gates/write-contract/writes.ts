/**
 * Writes in a TypeScript or JavaScript file, as the database will receive
 * them: supabase-js `.from('t').insert(rows)` and `.upsert(rows, options)`,
 * and raw SQL `INSERT INTO t (cols) …` written in a string (sql-writes.ts).
 */
import ts from 'typescript';
import { callsAfter, qualified, type ChainCall } from '../unindexed-reads/queries.js';
import { clientOf, type Client } from './client.js';
import { shapeOf } from './flow.js';
import { spanLines, unwrapExpression, type Row } from './rows.js';
import { LimitReached, newFlow, type Shape } from './shape.js';
import { Sources } from './sources.js';
import { sqlWrites } from './sql-writes.js';
import type { UnjudgedReason } from './unjudged.js';

export interface Write {
    /** The table: qualified when its schema is known and not public; the bare name when it is matched by name. */
    table: string;
    /**
     * How the table is found: `exact`ly; by `name`, in the one schema the migrations create it in (the client could
     * not be traced); or not at all (`dynamic`: a schema set from a value that is not literal).
     */
    match: 'exact' | 'name' | 'dynamic';
    line: number;
    /** Every line the write and its rows are written on: a change to any of them puts the finding in the change. */
    lines: number[];
    verb: 'insert' | 'upsert';
    /** Each set of rows one run of the code can send, judged one at a time; undefined when they are not fully known. */
    batches?: Row[][];
    /** Sent as a JSON array (supabase-js names every key of every row as a column, and fills a row's missing ones). */
    bulk: boolean;
    /** supabase-js `defaultToNull`: true (the default) sends a missing key as NULL; undefined when it is not a literal. */
    defaultToNull: boolean | undefined;
    /** The ON CONFLICT columns; undefined when there are none or they are not literal. */
    onConflict?: string[];
    /** Raw SQL `ON CONFLICT (cols) WHERE …`: a partial unique index can arbitrate it. */
    conflictPredicate?: boolean;
    /** Why it cannot be judged, when reading it already says (a table name that is not literal, a bound the flow reached). */
    unreadable?: UnjudgedReason;
    /** What to say about a bound reached instead of its reason's label (importers not searched). */
    note?: string;
    /** By file (absolute), the lines the rows were read from in other files: where a change can feed this write. */
    feeds?: Map<string, number[]>;
    /** By key, where the code made it optional (a conditional spread, an `if`): where a finding about it belongs. */
    origins?: Map<string, { file: string; line: number }[]>;
}

const WRITE_METHODS = new Set(['insert', 'upsert']);

/** The file's writes; `sources` gives the flow the files it may follow rows and clients into. */
export function findWrites(fileName: string, content: string, sources = new Sources()): Write[] {
    const source = sources.home(fileName, content);
    const writes: Write[] = [];
    const supabase = /supabase|postgrest/i.test(content);
    const visit = (node: ts.Node): void => {
        const write = supabaseWrite(source, node, sources, supabase);
        if (write) writes.push(write);
        writes.push(...sqlWrites(source, node));
        ts.forEachChild(node, visit);
    };
    visit(source);
    return writes;
}

/** `.from(…).insert(…)` or `.upsert(…)`: the write call. */
function writeCall(node: ts.Node): { first: ChainCall; from: ts.CallExpression & { expression: ts.PropertyAccessExpression } } | undefined {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'from') return undefined;
    const [first] = callsAfter(node);
    if (!node.arguments[0] || !first || !WRITE_METHODS.has(first.method) || !first.args[0]) return undefined;
    return { first, from: node as ts.CallExpression & { expression: ts.PropertyAccessExpression } };
}

/**
 * A write rooted at this `.from('t')` call, on a supabase-js client (the file says so, or the client traces to one).
 * A client that cannot be traced in a file that never names supabase is still a write seen: not judged (client).
 */
function supabaseWrite(source: ts.SourceFile, node: ts.Node, sources: Sources, supabase: boolean): Write | undefined {
    const found = writeCall(node);
    if (!found) return undefined;
    const { first, from } = found;
    const flow = newFlow(sources, source);
    const client = traceClient(from.expression.expression, flow);
    if (!supabase && !client.supabase && client.traced) return undefined;
    const call = from.parent.parent as ts.CallExpression;
    const rows = readRows(first.args[0], flow);
    const home = flow.state.lines.get(source.fileName) ?? new Set<number>();
    return {
        ...tableOf(from.arguments[0], client.schema),
        line: source.getLineAndCharacterOfPosition(from.expression.name.getStart(source)).line + 1,
        lines: [...new Set([...spanLines(call, source), ...home])].sort((a, b) => a - b),
        verb: first.method as Write['verb'],
        ...rows,
        ...optionsOf(first.args[1]),
        ...(first.method === 'insert' ? { onConflict: undefined } : {}),
        ...(!supabase && !client.supabase ? { unreadable: 'client' as const } : {}),
        ...(client.limit ? { unreadable: 'limit' as const, ...(client.note ? { note: client.note } : {}) } : {}),
        feeds: new Map([...flow.state.lines].filter(([file]) => file !== source.fileName).map(([file, lines]) => [file, [...lines].sort((a, b) => a - b)])),
        origins: flow.state.origins,
    };
}

/** The client, or, when following it reached the run's budget, an untraced one that says so. */
function traceClient(target: ts.Expression, flow: ReturnType<typeof newFlow>): Client & { limit?: boolean; note?: string } {
    try {
        return clientOf(target, flow);
    } catch (error) {
        if (error instanceof LimitReached) return { schema: null, traced: false, supabase: true, limit: true, note: error.note };
        throw error;
    }
}

function tableOf(arg: ts.Expression, schema: string | undefined | null): Pick<Write, 'table' | 'match' | 'unreadable'> {
    if (!ts.isStringLiteralLike(arg)) return { table: '', match: 'exact', unreadable: 'table' };
    if (schema === null) return { table: arg.text.toLowerCase(), match: 'dynamic' };
    return schema === undefined ? { table: arg.text.toLowerCase(), match: 'name' } : { table: qualified(schema, arg.text), match: 'exact' };
}

/** The rows a write sends: one row (its variants as one set) or arrays of them (each alternative its own set). */
function readRows(expression: ts.Expression, flow: ReturnType<typeof newFlow>): Pick<Write, 'batches' | 'bulk' | 'unreadable' | 'note'> {
    let shape: Shape | undefined;
    try {
        shape = shapeOf(expression, flow);
    } catch (error) {
        if (error instanceof LimitReached) return { bulk: false, unreadable: 'limit', ...(error.note ? { note: error.note } : {}) };
        throw error;
    }
    if (!shape || shape.record || shape.depth > 1) return { bulk: false };
    // One row: each variant is a row of its own. An array: each alternative is the set of rows one run sends.
    return shape.depth === 0 ? { batches: shape.alternatives.flat().map(row => [row]), bulk: false } : { batches: shape.alternatives, bulk: true };
}

/** `{ onConflict: 'a,b', defaultToNull: false }`; anything not literal is unknown. */
function optionsOf(arg: ts.Expression | undefined): Pick<Write, 'defaultToNull' | 'onConflict'> {
    if (!arg) return { defaultToNull: true };
    const node = unwrapExpression(arg);
    if (!ts.isObjectLiteralExpression(node) || node.properties.some(p => !ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p))) return { defaultToNull: undefined };
    const options: Pick<Write, 'defaultToNull' | 'onConflict'> = { defaultToNull: true };
    for (const property of node.properties) applyOption(options, property);
    return options;
}

/** One option: a literal `defaultToNull` or `onConflict`; a shorthand or computed one is unknown. */
function applyOption(options: Pick<Write, 'defaultToNull' | 'onConflict'>, property: ts.ObjectLiteralElementLike): void {
    const key = property.name && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) ? property.name.text : undefined;
    const value = ts.isPropertyAssignment(property) ? unwrapExpression(property.initializer) : undefined;
    if (key === 'defaultToNull') options.defaultToNull = booleanLiteral(value);
    if (key === 'onConflict' && value && ts.isStringLiteralLike(value)) options.onConflict = conflictColumns(value.text);
}

function booleanLiteral(node: ts.Expression | undefined): boolean | undefined {
    if (node?.kind === ts.SyntaxKind.TrueKeyword) return true;
    return node?.kind === ts.SyntaxKind.FalseKeyword ? false : undefined;
}

/** `'org_id, slug'`: the columns, by the exact names PostgREST is given (it quotes them; nothing is folded). */
function conflictColumns(text: string): string[] | undefined {
    const columns = text.split(',').map(c => c.trim()).filter(Boolean);
    if (columns.length === 0 || columns.some(c => !/^(?:"[^"]+"|[A-Za-z_][\w$]*)$/.test(c))) return undefined;
    return columns.map(c => (c.startsWith('"') ? c.slice(1, -1) : c));
}
