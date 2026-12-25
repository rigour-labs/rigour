/**
 * Which of the decisions written in the working tree count. Anyone who can edit the repository can write one, an agent
 * included, so an entry counts when the team has it (team-base.ts) or when a person's record says they made it here
 * (decisions.ts). What was already there the first time this version looks is taken as a person's, once per kind, so an
 * upgrade brings no settled finding back. In CI, where no person is and every run may be the first, the checkout is
 * read as it is; `--independent --base` is what holds a pull request to the base there.
 */
import { isCi } from '../utils/ci.js';
import { commonGitDir } from '../utils/local-state.js';
import { assertOwnRepository } from '../utils/profile.js';
import { decidedKeys, decisionsOf, recordDecisions, type DecisionKind } from './decisions.js';
import { changePersonFile, readPersonFile } from './person-dir.js';

const FILE = 'counted.json';
const SAID_KEPT = 1000;

/** One kind of entry, by where it is kept; each is looked at on its own. */
export type Area = 'dismissals' | 'reviewer-dismissals' | 'lessons' | 'compiled-checks' | 'settings' | 'report-only';

interface Seen { version: 1; looked: Area[]; said: string[] }

function readSeen(cwd: string): Seen {
    const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter(v => typeof v === 'string') : []);
    return readPersonFile<Seen>(cwd, FILE, read => ({ version: 1, looked: list((read as Seen)?.looked) as Area[], said: list((read as Seen)?.said) }), { version: 1, looked: [], said: [] });
}

/** Whether every area was looked at before: nothing is left to take stock of. */
export const lookedEverywhere = (cwd: string, areas: Area[]): boolean => {
    const { looked } = readSeen(cwd);
    return areas.every(area => looked.includes(area));
};

/** Whether what the checkout says is taken as it is: CI, a folder git does not keep (there is no team's copy), or a repository of another profile. */
export const readAsItIs = (cwd: string): boolean => isCi(undefined) || !commonGitDir(cwd) || !assertOwnRepository(cwd);

/** The first look at an area takes what is there as a person's. False when it was looked at before. */
export function takeAsAPersons(cwd: string, area: Area, kind: DecisionKind, keys: () => string[]): boolean {
    if (readSeen(cwd).looked.includes(area)) return false;
    try {
        // A first sync may be the first read after an approval. Keep that person's exact decision.
        const existing = new Set(decisionsOf(cwd, kind).map(d => d.key));
        recordDecisions(cwd, keys().filter(key => !existing.has(key)).map(key => ({ kind, key, answer: 'yes', by: 'there before', via: 'upgrade' })));
        changePersonFile(cwd, FILE, () => readSeen(cwd), seen => { seen.looked = [...new Set([...seen.looked, area])]; });
    } catch {
        // a home that cannot be written: taken as it is, now and next time
    }
    return true;
}

/** The keys among `present` that count. `team`: the keys the team's copy holds, read only when a person's record leaves some open. */
export function countedKeys(cwd: string, area: Area, kind: DecisionKind, present: string[], team: () => Iterable<string>): Set<string> {
    if (readAsItIs(cwd) || takeAsAPersons(cwd, area, kind, () => present)) return new Set(present);
    if (present.length === 0) return new Set();
    const mine = decidedKeys(cwd, kind);
    if (present.every(key => mine.has(key))) return new Set(present);
    const theirs = new Set(team());
    return new Set(present.filter(key => mine.has(key) || theirs.has(key)));
}

/** Those of `lines` not said here before, marked as said: what does not count is pointed out once, not at every stop. */
export function notSaidYet(cwd: string, lines: string[]): string[] {
    const fresh = lines.filter(line => !readSeen(cwd).said.includes(line));
    if (fresh.length) changePersonFile(cwd, FILE, () => readSeen(cwd), seen => { seen.said = [...seen.said, ...fresh].slice(-SAID_KEPT); });
    return fresh;
}
