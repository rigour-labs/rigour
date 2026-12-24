/**
 * Follow the names a feature shares with other repositories to their other end, and say where it is: a name taken away or
 * renamed that another repository still uses, a name with no other end among neighbours that have one, and names edited or
 * brought in that another repository uses too. A matching name can be a coincidence, so all of it is advice.
 */
import { changedNames, type ChangedName } from './changed-names.js';
import { isMigration } from './names.js';
import { endsOf, type End, type Place } from './search.js';

/** One repository of the feature, on one branch: how it reads now, and what the feature changes in it, when it does. */
export interface FeatureRepo {
    repo: string;
    /** Its branch of this feature; absent for this checkout, and for a repository read as its default branch. */
    branch?: string;
    place: Place;
    diff?: string;
}

export type NameKind = 'removed' | 'unmatched' | 'changed' | 'new';

export interface OtherEnd {
    repo: string;
    branch?: string;
    file: string;
    /** Not known for a place GitHub found, nor is where it was read. */
    line?: number;
    text: string;
    place?: Place;
    /** Only the feature's branch there has it: one of the two has to ship first. */
    unmerged?: boolean;
    /** How SQL names it there. */
    as?: End['as'];
}

export interface SharedName {
    kind: NameKind;
    name: string;
    /** The repository (and its branch, when it is not this checkout) whose change this is, and where in it. */
    repo: string;
    branch?: string;
    file: string;
    line: number;
    text: string;
    to?: string;
    /** The best place of each other repository that has it; for a name with none, one its neighbours have theirs in. */
    ends: OtherEnd[];
    /** For a name with none: how many of the names around it that place has. */
    around?: number;
}

export interface Followed {
    names: SharedName[];
    /** Names of the change with no other end in any repository read here, the likeliest to have one elsewhere first. */
    open: Array<{ name: string; entry: FeatureRepo; changed: ChangedName; gone: boolean }>;
    /** What git could not read, or not in time. */
    unread: FeatureRepo[];
}

/** In more than a third of the repositories read (four at least), a name is the organization's vocabulary, not a contract. */
const COMMON_SHARE = 1 / 3;
const COMMON_REPOS = 4;
/** A name's neighbours: what the same few lines name. */
const NEAR_LINES = 20;
/** How many neighbours must have their other end in one file before a name with none is worth a question. */
const NEIGHBOURS = 2;
/** A name new here that more repositories than this already have is their vocabulary: nothing of it hangs on this change. */
const NEW_REPOS = 2;
/** The most names of one change that are searched for, those it takes away first and those only beside it last. */
const MAX_NAMES = 1500;

const ORDER: NameKind[] = ['removed', 'unmatched', 'changed', 'new'];

interface Read { entry: FeatureRepo; names: ChangedName[]; ends: Map<string, End[]> }

export async function followNames(entries: FeatureRepo[], timeoutMs = 60_000): Promise<Followed> {
    const weight = (n: ChangedName) => (n.removed && !n.added ? 0 : n.added || n.removed ? 1 : 2);
    const names = entries.map(e => (e.diff ? changedNames(e.diff).sort((a, b) => weight(a) - weight(b)).slice(0, MAX_NAMES) : []));
    const all = [...new Set(names.flatMap(list => list.map(n => n.name)))];
    const ends = await Promise.all(entries.map(e => endsOf(e.place, all, timeoutMs)));
    const read: Read[] = entries.flatMap((entry, i) => (ends[i] ? [{ entry, names: names[i], ends: ends[i]! }] : []));
    const followed: Followed = { names: [], open: [], unread: entries.filter((_, i) => !ends[i]) };
    const repos = new Set(read.map(r => r.entry.repo));
    const inCode = (r: Read, name: string) => (r.ends.get(name) ?? []).filter(e => !e.trial);
    const common = (name: string) => {
        const having = new Set(read.filter(r => inCode(r, name).length > 0).map(r => r.entry.repo)).size;
        return having >= COMMON_REPOS && having > repos.size * COMMON_SHARE;
    };
    // Lonely names are asked about only while both sides are being written: alone, a change names much of its own.
    const together = new Set(read.filter(r => r.names.length > 0).map(r => r.entry.repo)).size > 1;
    for (const change of read) {
        const others = read.filter(r => r.entry.repo !== change.entry.repo);
        const list = change.names.filter(n => !common(n.name)).map(n => {
            const here = inCode(change, n.name);
            return { n, here, kind: kindOf(n, here), reached: reach(n, others, inCode) };
        });
        for (const { n, reached, here, kind } of list) {
            if (!n.added && !n.removed) continue; // beside the change: only a neighbour
            const at = { name: n.name, repo: change.entry.repo, ...(change.entry.branch ? { branch: change.entry.branch } : {}), file: n.file, line: n.line, text: n.text.slice(0, 160), ...(n.to ? { to: n.to } : {}) };
            // A column is its table's: said only when it is gone, and only where that table is known too, when its name says which it is.
            if (n.as === 'column' && kind !== 'removed') continue;
            const tables = n.as === 'column' ? list.filter(t => t.n.as === 'table' && t.n.file === n.file) : [];
            const table = tables.length ? new Set(tables.flatMap(t => t.reached.map(end => end.repo))) : undefined;
            // The other repository's own branch of the feature may have taken it out already, whatever its others still say.
            const still = kind === 'removed' ? reached.filter(end => (table?.has(end.repo) ?? true) && !others.some(o => o.entry.repo === end.repo && o.entry.branch && inCode(o, n.name).length === 0))
                : reached.filter(end => end.as !== 'column'); // another table's column of the same name says nothing
            // Not on the other's default branch yet: its own branch brings it in.
            const ends = still.map(end => ({ ...end, ...(kind !== 'removed' && broughtIn(others, end, n.name, inCode) ? { unmerged: true } : {}) }));
            if (kind === 'new' && ends.length > NEW_REPOS) continue;
            if (ends.length) followed.names.push({ kind, ...at, ends });
            else if (n.sure && (kind === 'removed' ? reached.length === 0 : reached.every(end => end.as === 'column'))) {
                const near = together && kind === 'new' && asks(n) && here.every(e => e.file === n.file || e.as === 'column') ? nearestEnd(n, list, others, inCode) : undefined;
                if (near) followed.names.push({ kind: 'unmatched', ...at, ends: [near.end], around: near.names });
                else followed.open.push({ name: n.name, entry: change.entry, changed: n, gone: kind === 'removed' });
            }
        }
    }
    followed.names = once(followed.names).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (b.around ?? 0) - (a.around ?? 0));
    return followed;
}

/** Where the other repositories have a name, the best place of each; an unsure name counts only where the other end is sure. */
function reach(n: ChangedName, others: Read[], inCode: (r: Read, name: string) => End[]): OtherEnd[] {
    const best = new Map<string, OtherEnd & { sure: boolean }>();
    for (const r of others) {
        for (const e of inCode(r, n.name)) {
            if (!n.sure && !e.sure) continue;
            const known = best.get(r.entry.repo);
            // What names it in its own right before a column that happens to be called the same.
            if (known && known.as !== 'column' && e.as === 'column') continue;
            // On the feature's own branch before the default one, sure before unsure, then the line that says the least else.
            if (known && (known.as === 'column') === (e.as === 'column') && Number(!!known.branch) * 2 + Number(known.sure) > Number(!!r.entry.branch) * 2 + Number(e.sure)) continue;
            if (known && (known.as === 'column') === (e.as === 'column') && !!known.branch === !!r.entry.branch && known.sure === e.sure && known.text.length <= e.text.length) continue;
            best.set(r.entry.repo, { repo: r.entry.repo, ...(r.entry.branch ? { branch: r.entry.branch } : {}), file: e.file, line: e.line, text: e.text.slice(0, 160), place: r.entry.place, sure: e.sure, ...(e.as ? { as: e.as } : {}) });
        }
    }
    return [...best.values()].map(({ sure: _, ...end }) => end);
}

/** Taken away: on no line of the repository's code any more. Brought in: only where the change added it. */
function kindOf(n: ChangedName, here: End[]): NameKind {
    if (n.removed && here.every(e => isMigration(e.file))) return 'removed';
    return n.added && !n.removed && here.every(e => n.places.has(`${e.file}:${e.line}`)) ? 'new' : 'changed';
}

/** Files that only list and describe names. */
const LISTS = /\.ya?ml$/;

/** Whether a name with no other end is worth a question: one that is sent or read, not a table where it is made or listed. */
const asks = (n: ChangedName): boolean => (n.as === undefined && !LISTS.test(n.file)) || (n.as === 'table' && n.file.endsWith('.lkml'));

/** Whether the feature's branch of the other repository is what brings a name in there. */
function broughtIn(others: Read[], end: OtherEnd, name: string, inCode: (r: Read, name: string) => End[]): boolean {
    const read = end.branch ? others.find(r => r.entry.repo === end.repo && r.entry.branch === end.branch) : undefined;
    const known = read?.names.find(n => n.name === name);
    return !!read && !!known && kindOf(known, inCode(read, name)) === 'new';
}

/** The file of another repository where the names around this one have their other end, which then leaves this one out. */
function nearestEnd(n: ChangedName, all: Array<{ n: ChangedName }>, others: Read[], inCode: (r: Read, name: string) => End[]): { names: number; end: OtherEnd } | undefined {
    const near = all.filter(o => o.n !== n && o.n.sure && o.n.as !== 'column' && o.n.file === n.file && Math.abs(o.n.line - n.line) <= NEAR_LINES);
    let best: { names: number; end: OtherEnd } | undefined;
    for (const r of others) {
        const files = new Map<string, End[]>();
        for (const o of near) for (const file of new Set(inCode(r, o.n.name).filter(e => e.sure && e.as !== 'column' && !LISTS.test(e.file)).map(e => e.file))) files.set(file, [...files.get(file) ?? [], inCode(r, o.n.name).find(e => e.file === file && e.sure)!]);
        for (const [file, ends] of files) {
            if (ends.length < NEIGHBOURS || ends.length <= (best?.names ?? 0)) continue;
            best = { names: ends.length, end: { repo: r.entry.repo, ...(r.entry.branch ? { branch: r.entry.branch } : {}), file, line: ends[0].line, text: ends[0].text.slice(0, 160), place: r.entry.place } };
        }
    }
    return best;
}

/**
 * A name two branches of the feature both change, said once: the first of the strongest kind. So is a table written with its
 * schema and without.
 */
function once(names: SharedName[]): SharedName[] {
    const kept = new Map<string, SharedName>();
    for (const n of names) {
        const known = kept.get(n.name);
        if (!known || ORDER.indexOf(n.kind) < ORDER.indexOf(known.kind)) kept.set(n.name, n);
    }
    return [...kept.values()].filter(n => kept.get(n.name.slice(n.name.lastIndexOf('.') + 1))?.kind !== n.kind || !n.name.includes('.'));
}
