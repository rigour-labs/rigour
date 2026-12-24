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
const NEAR_LINES = 12;
/** How many neighbours must have their other end in one file before a name with none is worth a question. */
const NEIGHBOURS = 2;
/** The most names of one change that are searched for: past it the change is a bulk move, not a contract. */
const MAX_NAMES = 600;

const ORDER: NameKind[] = ['removed', 'unmatched', 'changed', 'new'];

interface Read { entry: FeatureRepo; names: ChangedName[]; ends: Map<string, End[]> }

export async function followNames(entries: FeatureRepo[], timeoutMs = 20_000): Promise<Followed> {
    const names = entries.map(e => (e.diff ? changedNames(e.diff).slice(0, MAX_NAMES) : []));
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
        const list = change.names.filter(n => !common(n.name)).map(n => ({ n, reached: reach(n, others, inCode), here: inCode(change, n.name) }));
        for (const { n, reached, here } of list) {
            if (!n.added && !n.removed) continue; // beside the change: only a neighbour
            const at = { name: n.name, repo: change.entry.repo, ...(change.entry.branch ? { branch: change.entry.branch } : {}), file: n.file, line: n.line, text: n.text.slice(0, 160), ...(n.to ? { to: n.to } : {}) };
            const kind = kindOf(n, here);
            // The other repository's own branch of the feature may have taken it out already, whatever its others still say.
            const still = kind === 'removed' ? reached.filter(end => !others.some(o => o.entry.repo === end.repo && o.entry.branch && inCode(o, n.name).length === 0)) : reached;
            if (still.length) followed.names.push({ kind, ...at, ends: still });
            else if (reached.length === 0 && n.sure) {
                const near = together && n.added && here.every(e => e.file === n.file) ? nearestEnd(n, list) : undefined;
                if (near) followed.names.push({ kind: 'unmatched', ...at, ends: [near] });
                else followed.open.push({ name: n.name, entry: change.entry, changed: n, gone: kind === 'removed' });
            }
        }
    }
    followed.names = once(followed.names).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
    return followed;
}

/** Where the other repositories have a name, the best place of each; an unsure name counts only where the other end is sure. */
function reach(n: ChangedName, others: Read[], inCode: (r: Read, name: string) => End[]): OtherEnd[] {
    const best = new Map<string, OtherEnd & { sure: boolean }>();
    for (const r of others) {
        for (const e of inCode(r, n.name)) {
            if (!n.sure && !e.sure) continue;
            const known = best.get(r.entry.repo);
            // On the feature's own branch before the default one, sure before unsure, then the line that says the least else.
            if (known && Number(!!known.branch) * 2 + Number(known.sure) > Number(!!r.entry.branch) * 2 + Number(e.sure)) continue;
            if (known && !!known.branch === !!r.entry.branch && known.sure === e.sure && known.text.length <= e.text.length) continue;
            best.set(r.entry.repo, { repo: r.entry.repo, ...(r.entry.branch ? { branch: r.entry.branch } : {}), file: e.file, line: e.line, text: e.text.slice(0, 160), place: r.entry.place, sure: e.sure });
        }
    }
    return [...best.values()].map(({ sure: _, ...end }) => end);
}

/** Taken away: on no line of the repository's code any more. Brought in: only where the change added it. */
function kindOf(n: ChangedName, here: End[]): NameKind {
    if (n.removed && here.every(e => isMigration(e.file))) return 'removed';
    return n.added && !n.removed && here.every(e => n.places.has(`${e.file}:${e.line}`)) ? 'new' : 'changed';
}

/** The file of another repository where the names around this one have their other end, which then leaves this one out. */
function nearestEnd(n: ChangedName, all: Array<{ n: ChangedName; reached: OtherEnd[] }>): OtherEnd | undefined {
    const reached = new Map<string, OtherEnd[]>();
    for (const near of all) {
        if (near.n === n || !near.n.sure || near.n.file !== n.file || Math.abs(near.n.line - n.line) > NEAR_LINES) continue;
        for (const end of near.reached) {
            const key = `${end.repo}\0${end.file}`;
            reached.set(key, [...reached.get(key) ?? [], end]);
        }
    }
    return [...reached.values()].filter(ends => ends.length >= NEIGHBOURS).sort((a, b) => b.length - a.length)[0]?.[0];
}

/** A name two branches of the feature both change, said once: the first of the strongest kind. */
function once(names: SharedName[]): SharedName[] {
    const kept = new Map<string, SharedName>();
    for (const n of names) {
        const known = kept.get(n.name);
        if (!known || ORDER.indexOf(n.kind) < ORDER.indexOf(known.kind)) kept.set(n.name, n);
    }
    return [...kept.values()];
}
