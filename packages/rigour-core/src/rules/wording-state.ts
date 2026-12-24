/**
 * What became of the rules nothing can check, kept beside what a person decided (person/person-dir.ts), one for all of a
 * repository's worktrees: which an agent was asked to word, which it called a matter of judgment, and which a person
 * had reworded.
 */
import { changePersonFile, readPersonFile } from '../person/person-dir.js';

const FILE = 'rule-wordings.json';
const KEPT = 500;

export interface WordingState {
    /** Rules put to an agent by Rigour itself, newest last; each is put once. */
    asked: Array<{ rule: string; session: string; at: string }>;
    /** Rules an agent read and says no file or code settles, with its reason. */
    judgment: Array<{ rule: string; why: string; at: string }>;
    /** Rules a person had reworded, by the id before and after. */
    reworded: Array<{ rule: string; now: string; at: string }>;
}

export function readWordings(cwd: string): WordingState {
    const list = <T>(value: unknown): T[] => (Array.isArray(value) ? value.filter(entry => typeof entry?.rule === 'string') : []);
    return readPersonFile<WordingState>(cwd, FILE, read => {
        const state = read as Partial<WordingState> | null;
        return { asked: list(state?.asked), judgment: list(state?.judgment), reworded: list(state?.reworded) };
    }, { asked: [], judgment: [], reworded: [] });
}

/** Adds one entry, in place of what was said of that rule before. */
export function rememberWording<K extends keyof WordingState>(cwd: string, kind: K, entry: Omit<WordingState[K][number], 'at'> & { rule: string }): void {
    changePersonFile(cwd, FILE, () => ({ version: 1, ...readWordings(cwd) }), state => {
        const others = (state[kind] as Array<{ rule: string }>).filter(known => known.rule !== entry.rule);
        Object.assign(state, { [kind]: [...others, { ...entry, at: new Date().toISOString() }].slice(-KEPT) });
    });
}
