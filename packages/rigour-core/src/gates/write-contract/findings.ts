/**
 * What the database will do with a write, judged against the table's contract:
 *
 * (a) a NOT NULL column with no default that no row sets: rejected;
 * (b) a bulk write whose rows set different keys: supabase-js sends a key
 *     missing from a row as NULL (unless `defaultToNull: false`, which sends
 *     the column's default), so a NOT NULL column gets NULL: rejected;
 * (c) a literal outside a CHECK list or enum: rejected;
 * (d) an ON CONFLICT target no unique constraint or index matches: rejected.
 *
 * Only when both are fully known: the write's shape, and a table created by
 * exactly one migrations set that nothing unmodelled touched. A key that is
 * not one of the table's columns means the schema here is not the one the
 * code runs against, so that write is not judged at all. A write that is not
 * judged, in full or in part, says why (unjudged.ts).
 */
import type { IndexDef, Schema } from '../unindexed-reads/schema.js';
import type { Column, Literal } from './columns.js';
import type { Contracts, TableContract } from './table.js';
import type { Row } from './rows.js';
import type { UnjudgedReason } from './unjudged.js';
import type { Write } from './writes.js';

export interface Database { contracts: Contracts; indexes: Schema }

export interface Issue {
    message: string;
    hint: string;
    /** The column a missing or uneven key is about: where the code made it optional is where the finding belongs. */
    column?: string;
}

/** What the database will reject, and, when the write could not be judged in full, why not. */
export interface Judgement { issues: Issue[]; unjudged?: UnjudgedReason }

/** Reasons that leave nothing to judge: no table, no rows, or a client that may not be supabase-js. */
const UNREAD = new Set<UnjudgedReason>(['table', 'shape', 'client']);

export function judgeWrite(write: Write, databases: Database[]): Judgement {
    if (write.unreadable && UNREAD.has(write.unreadable)) return { issues: [], unjudged: write.unreadable };
    const target = targetOf(write, databases);
    if (typeof target === 'string') return { issues: [], unjudged: target };
    const { db, key, table, indexes } = target;
    const named = { ...write, table: key };
    const issues = [...conflictIssues(named, table, indexes), ...(write.batches ? rowIssues(named, write.batches, table, db.contracts) : [])];
    const unjudged = write.unreadable ?? (!write.batches ? 'shape' : hasDomain(table, db.contracts) ? 'type' : undefined);
    return { issues: issues.filter((issue, i) => issues.findIndex(other => other.message === issue.message) === i), ...(unjudged ? { unjudged } : {}) };
}

/** The table the write is to, read in full from the migrations; or why it cannot be judged against one. */
function targetOf(write: Write, databases: Database[]): { db: Database; key: string; table: TableContract; indexes: IndexDef[] } | UnjudgedReason {
    const located = locate(write, databases);
    if (typeof located === 'string') return write.unreadable ?? located;
    const table = located.db.contracts.tables.get(located.key)!;
    const indexes = located.db.indexes.get(located.key);
    if (table.unknown || !indexes || indexes.uncertain || !columnsKnown(write, table)) return 'table';
    return { ...located, table, indexes: indexes.indexes };
}

/** Every key the rows name and every conflict column is one of the table's columns. */
function columnsKnown(write: Write, table: TableContract): boolean {
    const keys = new Set((write.batches ?? []).flat().flatMap(row => [...row.keys()]));
    return [...keys, ...(write.onConflict ?? [])].every(column => table.columns.has(column));
}

/** A column of a domain type, whose own NOT NULL and DEFAULT are not read: the write is not judged in full. */
function hasDomain(table: TableContract, contracts: Contracts): boolean {
    return [...table.columns.values()].some(column => !column.generated && contracts.domains.has(column.type));
}

/** The one table the write is to: by its exact name, or by its bare name when that is in one schema only. */
function locate(write: Write, databases: Database[]): { db: Database; key: string } | UnjudgedReason {
    if (write.match === 'dynamic') return 'schema';
    const keys = write.match === 'exact' ? [write.table]
        : [...new Set(databases.flatMap(db => [...db.contracts.tables.keys()].filter(key => key.slice(key.lastIndexOf('.') + 1) === write.table)))];
    if (keys.length > 1) return 'schema';
    const found = keys.length === 1 ? databases.filter(db => db.contracts.tables.has(keys[0])) : [];
    return found.length === 1 ? { db: found[0], key: keys[0] } : 'table';
}

function rowIssues(write: Write, batches: Row[][], table: TableContract, contracts: Contracts): Issue[] {
    return [...table.columns].flatMap(([name, column]) => (column.generated || contracts.domains.has(column.type) ? [] : [
        ...presenceIssues(write, batches, name, column),
        ...batches.flatMap(rows => outsideValues(write, rows, name, allowedValues(column, table, name, contracts))),
    ]));
}

/**
 * (a) and (b), judged one set of rows at a time: a required column a row never sends (in every set: "never sets"; in
 * some: "can leave out"), or a bulk write naming a key some rows do not send.
 */
function presenceIssues(write: Write, batches: Row[][], name: string, column: Column): Issue[] {
    const outcomes = batches.map(rows => presence(write, rows, name, column));
    const issues: Issue[] = [];
    if (outcomes.includes('missing')) issues.push(outcomes.every(outcome => outcome === 'missing') ? missing(write, name) : sometimesMissing(write, name));
    if (outcomes.includes('uneven')) issues.push(uneven(write, name, column));
    return issues;
}

/**
 * One set of rows. A row sends a key when it has a value for it (`k: undefined` names it but sends nothing). A single
 * row that does not send a required column with no default is rejected. supabase-js names every key of a bulk write as
 * a column and sends NULL (or, with `defaultToNull: false`, the default) for a row without it.
 */
function presence(write: Write, rows: Row[], name: string, column: Column): 'ok' | 'missing' | 'uneven' {
    const sent = rows.filter(row => row.has(name) && row.get(name)!.kind !== 'undefined').length;
    const required = column.notNull && !column.hasDefault;
    if (!write.bulk || !rows.some(row => row.has(name))) return sent === 0 && required ? 'missing' : 'ok';
    return sent < rows.length && unevenFails(column, write.defaultToNull) ? 'uneven' : 'ok';
}

/** Literals the rows give a column that its enum or CHECK list does not allow (compared only with literals of the same kind). */
function outsideValues(write: Write, rows: Row[], name: string, allowed: Allowed | undefined): Issue[] {
    if (!allowed) return [];
    const issues: Issue[] = [];
    for (const row of rows) {
        const value = row.get(name);
        if (!value || value.kind === 'other' || value.kind === 'undefined' || !allowed.values.every(a => a.kind === value.kind)) continue;
        if (!allowed.values.some(a => same(a, value))) issues.push(outside(write, name, value, allowed));
    }
    return issues;
}

/** A key some rows lack gets NULL (defaultToNull, the default) or the column's default (`defaultToNull: false`). */
function unevenFails(column: Column, defaultToNull: boolean | undefined): boolean {
    if (!column.notNull) return false;
    return defaultToNull === true || !column.hasDefault;
}

/** The literals a column accepts: its enum's labels, or a CHECK list on it (the first such list). */
interface Allowed { values: Literal[]; source: string }

function allowedValues(column: Column, table: TableContract, name: string, contracts: Contracts): Allowed | undefined {
    const labels = column.type.endsWith('[]') ? undefined : contracts.enums.get(column.type);
    if (labels) return { values: labels.map(text => ({ kind: 'string', text })), source: `its enum type \`${column.type}\`` };
    const check = table.checks.find(c => c.column === name && c.values);
    return check?.values ? { values: check.values, source: `its CHECK constraint${check.name ? ` \`${check.name}\`` : ''}` } : undefined;
}

function shown(value: Literal): string {
    return value.kind === 'string' ? `'${value.text}'` : value.text;
}

function same(allowed: Literal, value: Literal): boolean {
    return allowed.kind === 'number' ? Number(allowed.text) === Number(value.text) : allowed.text === value.text;
}

function conflictIssues(write: Write, table: TableContract, indexes: IndexDef[]): Issue[] {
    if (!write.onConflict || table.exclusion) return [];
    const target = new Set(write.onConflict);
    const covering = indexes.filter(index => index.unique && index.keys && index.keys.length === target.size && index.keys.every(key => target.has(key)));
    // A partial index arbitrates only for a target with a WHERE (raw SQL can write one); a deferrable constraint never does.
    if (covering.some(index => !index.deferrable && (index.predicate.length === 0 || write.conflictPredicate))) return [];
    const list = write.onConflict.map(c => `\`${c}\``).join(', ');
    if (covering.length > 0) return [unusableKey(write, list, covering.some(index => index.deferrable))];
    return [{
        message: `The ${write.verb} on \`${write.table}\` resolves conflicts on (${list}), but no unique constraint or unique index on \`${write.table}\` covers exactly those columns: Postgres rejects it ("there is no unique or exclusion constraint matching the ON CONFLICT specification").`,
        hint: `Add a unique constraint on (${list}) in a new migration, or name the columns of an existing one.`,
    }];
}

/** Only a partial or a deferrable unique key covers the target: Postgres cannot use either as the arbiter. */
function unusableKey(write: Write, list: string, deferrable: boolean): Issue {
    const why = deferrable
        ? 'only a deferrable unique constraint covers those columns, and Postgres refuses a deferrable constraint as an ON CONFLICT arbiter'
        : 'only a partial unique index (one with a WHERE) covers those columns, and a conflict target without that predicate cannot use it';
    return {
        message: `The ${write.verb} on \`${write.table}\` resolves conflicts on (${list}), but ${why}: Postgres rejects it ("there is no unique or exclusion constraint matching the ON CONFLICT specification").`,
        hint: deferrable
            ? `Add a unique constraint on (${list}) that is NOT DEFERRABLE.`
            : `Add a unique constraint on (${list}) without a WHERE, or write the insert in SQL with the index's predicate after the target.`,
    };
}

function sometimesMissing(write: Write, column: string): Issue {
    return {
        message: `This ${write.verb} into \`${write.table}\` can leave out column \`${column}\` (only some ways of building the row set it), which is NOT NULL with no default: the database will reject it then.`,
        hint: `Set \`${column}\` on every path that builds the row, or give the column a default in a migration.`,
        column,
    };
}

function missing(write: Write, column: string): Issue {
    return {
        column,
        message: `This ${write.verb} into \`${write.table}\` never sets column \`${column}\`, which is NOT NULL with no default: the database will reject it.`,
        hint: `Set \`${column}\` in every row, or give the column a default in a migration.`,
    };
}

function uneven(write: Write, column: string, contract: Column): Issue {
    const nullSent = write.defaultToNull === true;
    return {
        column,
        message: nullSent
            ? `Rows in this ${write.verb} into \`${write.table}\` don't all set \`${column}\`; supabase-js sends the key as NULL for the ones that don't, and \`${column}\` is NOT NULL: the database will reject the whole batch.`
            : `Rows in this ${write.verb} into \`${write.table}\` don't all set \`${column}\`, which is NOT NULL with no default: the database will reject the whole batch.`,
        hint: nullSent && contract.hasDefault
            ? `Set \`${column}\` in every row, or pass \`defaultToNull: false\` so a missing key takes the column's default.`
            : `Set \`${column}\` in every row.`,
    };
}

function outside(write: Write, column: string, value: Literal, allowed: Allowed): Issue {
    const list = allowed.values.map(shown).join(', ');
    return {
        message: `The ${write.verb} into \`${write.table}\` sets \`${column}\` to ${shown(value)}, but ${allowed.source} only allows ${list}: the database will reject it.`,
        hint: `Use one of ${list}, or widen the constraint in a migration.`,
    };
}
