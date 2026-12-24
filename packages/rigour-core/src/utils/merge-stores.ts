/**
 * Two copies of one of Rigour's JSON stores made into one, nothing lost: what each worktree kept for itself before the
 * repository kept it once. An entry only one side has is taken; where both have it, the newer wins and the older is
 * handed back, so the caller can keep it. What the old copy held when it was last taken over (`before`) is not taken
 * again: a note forgotten since then stays forgotten.
 */
type Entry = Record<string, unknown>;
export type Store = Record<string, unknown>;

/** Where a store keeps its entries: a list by a field of each, or a record by name; and the field that dates one. */
interface Shape { field: string; id?: string; at: string }

const SHAPES: Partial<Record<string, Shape>> = {
    'memory.json': { field: 'memories', at: 'timestamp' },
    'dlp-feedback.json': { field: 'entries', id: 'fingerprint', at: 'lastSeenAt' },
    'review-lessons.json': { field: 'lessons', id: 'id', at: 'updatedAt' },
    'dismissed.json': { field: 'entries', id: 'key', at: 'at' },
    'dismissed-review-items.json': { field: 'entries', id: 'id', at: 'at' },
    'rule-overrides.json': { field: 'entries', id: 'key', at: 'at' },
    'compiled-checks.json': { field: 'checks', id: 'id', at: 'at' },
    'outcomes.json': { field: 'outcomes', at: 'checkedAt' },
};
/** Counts of each check's findings fixed and dismissed: two worktrees' add up. */
const COUNTS = 'check-outcomes.json';

export interface Merged {
    store: Store;
    /** Entries that gave way to a newer one, by id. */
    older: Array<{ id: string; entry: Entry }>;
}

/** `shared` with what `mine` added or changed since `before`; undefined when that is nothing. `name` is the store's file name. */
export function mergeStores(name: string, shared: Store, mine: Store, before: Store): Merged | undefined {
    if (name === COUNTS) return addCounts(shared, mine, before);
    const shape = SHAPES[name];
    if (!shape) return wholeFile(shared, mine, before);
    const [ours, taken] = [entriesOf(mine, shape), entriesOf(before, shape)];
    const merged = entriesOf(shared, shape);
    const older: Merged['older'] = [];
    let changed = false;
    for (const [id, entry] of ours) {
        const there = merged.get(id);
        if (same(entry, taken.get(id)) || same(entry, there)) continue;
        changed = true;
        const [kept, gave] = there ? byAge(entry, there, shape) : [entry];
        merged.set(id, gave && name === 'review-lessons.json' ? withEvidenceOf(kept, gave) : kept);
        if (gave) older.push({ id, entry: gave });
    }
    if (!changed) return undefined;
    const all = shape.id ? [...merged.values()] : Object.fromEntries(merged);
    return { store: { ...mine, ...shared, [shape.field]: all }, older };
}

/** A file that is one entry by itself (a learned rule): taken where there is none, or once it was learned again. */
function wholeFile(shared: Store, mine: Store, before: Store): Merged | undefined {
    const is = (store: Store) => Object.keys(store).length > 0;
    if (!is(mine) || same(mine, before) || same(mine, shared) || (is(shared) && !is(before))) return undefined;
    return { store: mine, older: [] };
}

function entriesOf(store: Store, { field, id }: Shape): Map<string, Entry> {
    const held = store[field];
    if (!held || typeof held !== 'object') return new Map();
    const entries = (Array.isArray(held) ? held.map(e => [id ? (e as Entry)?.[id] : undefined, e]) : Object.entries(held)) as Array<[unknown, Entry]>;
    return new Map(entries.filter((pair): pair is [string, Entry] => typeof pair[0] === 'string' && !!pair[1] && typeof pair[1] === 'object'));
}

/** The same entry: a note saved twice with the same words is one note, whenever each was saved. */
function same(a: Entry, b: Entry | undefined): boolean {
    if (!b) return false;
    return typeof a.value === 'string' && 'timestamp' in a ? a.value === b.value : JSON.stringify(a) === JSON.stringify(b);
}

/** The newer of two, then the older; what is shared already stays when neither is. */
function byAge(mine: Entry, there: Entry, { at }: Shape): [Entry, Entry] {
    const date = (entry: Entry) => Date.parse(String(entry[at] ?? '')) || 0;
    return date(mine) > date(there) ? [mine, there] : [there, mine];
}

interface Evidence { kind?: string; comment?: string; at?: string; postedAt?: string }
/** What a person said of a lesson that settles its state. */
const DECISIONS = new Set(['accepted', 'rejected', 'not-a-rule', 'took-back']);

/** A lesson two worktrees each learned more about: every piece of evidence of both, in order, and the state the last decision gave it. */
function withEvidenceOf(kept: Entry, gave: Entry): Entry {
    const evidence = [...evidenceOf(kept)];
    for (const e of evidenceOf(gave)) {
        if (evidence.some(x => x.kind === e.kind && x.comment === e.comment)) continue;
        const later = evidence.findIndex(x => when(x) > when(e));
        evidence.splice(later === -1 ? evidence.length : later, 0, e);
    }
    const decided = lastDecided(gave) > lastDecided(kept) ? gave : kept;
    const { promotedBy: _was, ...lesson } = kept;
    return { ...lesson, state: decided.state, ...(decided.promotedBy ? { promotedBy: decided.promotedBy } : {}), evidence };
}

const evidenceOf = (lesson: Entry): Evidence[] => (Array.isArray(lesson.evidence) ? lesson.evidence as Evidence[] : []);
const when = (e: Evidence) => Date.parse(e.at ?? e.postedAt ?? '') || 0;
const lastDecided = (lesson: Entry) => Math.max(0, ...evidenceOf(lesson).filter(e => DECISIONS.has(e.kind ?? '')).map(when));

function addCounts(shared: Store, mine: Store, before: Store): Merged | undefined {
    const store: Store = { ...shared };
    let changed = false;
    for (const [check, counts] of Object.entries(mine)) {
        for (const kind of ['fixed', 'dismissed']) {
            const more = countIn(counts, kind) - countIn(before[check], kind);
            if (more <= 0) continue;
            store[check] = { fixed: 0, dismissed: 0, ...(store[check] as Entry), [kind]: countIn(store[check], kind) + more };
            changed = true;
        }
    }
    return changed ? { store, older: [] } : undefined;
}

const countIn = (counts: unknown, kind: string): number => Number((counts as Entry | undefined)?.[kind]) || 0;
