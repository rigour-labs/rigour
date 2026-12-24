/**
 * Where an agent's saved notes live (`rigour_remember`), read by recall, the briefing and Studio: `repo` in the git
 * directory every worktree of the repository shares, `user` in `~/.rigour/` for every repository. One place, so what an
 * agent saves in one worktree is what the next one is told in another.
 */
import fs from 'fs';
import path from 'path';
import { withFileLock, writeJsonAtomic } from '../utils/file-lock.js';
import { repositoryStatePath } from '../utils/repository-state.js';
import { rigourUserDir } from '../utils/user-state.js';
import type { MemoryEntry, MemoryScope } from './recall.js';

export interface MemoryStore {
    memories: Record<string, { value: string; timestamp: string }>;
}

const FILE = 'memory.json';
/** Notes that gave way to a newer one under the same key when worktrees' own copies became one: kept, and shown by a recall of the key. */
const OLDER_FILE = 'memory-older.jsonl';
export interface OlderNote { key: string; value: string; timestamp?: string }

/**
 * False when RIGOUR_USER_MEMORY=off. A process kept apart from the user's other work (a private HOME per employer, a
 * sandbox) then never reads or writes ~/.rigour/memory.json, even if it is started with the real home by mistake.
 */
export function userMemoryEnabled(): boolean {
    return process.env.RIGOUR_USER_MEMORY?.trim().toLowerCase() !== 'off';
}

/** The file a scope's notes are kept in. Its folder is not created here. */
export function memoryFile(cwd: string, scope: MemoryScope): string {
    if (scope === 'user') return path.join(rigourUserDir(), FILE);
    return repositoryStatePath(cwd, FILE, keepOlderNotes);
}

function keepOlderNotes(older: Array<{ id: string; entry: Record<string, unknown> }>, notes: string): void {
    if (older.length) fs.appendFileSync(path.join(path.dirname(notes), OLDER_FILE), older.map(({ id, entry }) => `${JSON.stringify({ key: id, value: entry.value, timestamp: entry.timestamp })}\n`).join(''));
}

/** Changes a scope's notes under their lock: agents in two worktrees saving at once each keep what they saved. */
export function changeNotes<T>(cwd: string, scope: MemoryScope, change: (notes: MemoryStore['memories']) => T): T {
    const file = memoryFile(cwd, scope);
    return withFileLock(file, "Rigour's saved notes", () => {
        setAsideUnreadable(file);
        const store = notesIn(file);
        const result = change(store.memories);
        writeJsonAtomic(file, store);
        return result;
    });
}

/**
 * Notes that cannot be read are kept under another name before new ones are written: never written over. Read twice
 * first, since an earlier Rigour does not write the file in one go.
 */
function setAsideUnreadable(file: string): void {
    const readable = () => {
        try {
            JSON.parse(fs.readFileSync(file, 'utf8'));
            return true;
        } catch {
            return false;
        }
    };
    if (!fs.existsSync(file) || readable()) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    if (!readable()) fs.renameSync(file, `${file}.unreadable-${Date.now()}`);
}

/** The notes once saved under `key` in another worktree that a newer one replaced, newest first. */
export function olderNotes(cwd: string, key: string): OlderNote[] {
    try {
        const lines = fs.readFileSync(path.join(path.dirname(memoryFile(cwd, 'repo')), OLDER_FILE), 'utf8').split('\n').filter(Boolean);
        return lines.map(line => JSON.parse(line) as OlderNote).filter(note => note.key === key).sort((a, b) => (b.timestamp ?? '').localeCompare(a.timestamp ?? ''));
    } catch {
        return [];
    }
}

/** A scope's notes; none when there is no file, it cannot be read as notes, or user memory is off. */
export function readMemoryStore(cwd: string, scope: MemoryScope): MemoryStore {
    return scope === 'user' && !userMemoryEnabled() ? { memories: {} } : notesIn(memoryFile(cwd, scope));
}

function notesIn(file: string): MemoryStore {
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.memories && typeof parsed.memories === 'object') return parsed as MemoryStore;
    } catch {
        // no notes yet, or a file nobody can read as notes
    }
    return { memories: {} };
}

/** Every saved note: this repository's first, then the user's own; a repository note wins a shared key. */
export function savedNotes(cwd: string): MemoryEntry[] {
    const entries = (scope: MemoryScope) => Object.entries(readMemoryStore(cwd, scope).memories)
        .filter(([, m]) => typeof m?.value === 'string')
        .map(([key, m]) => ({ scope, key, value: m.value, timestamp: m.timestamp }));
    const repo = entries('repo');
    const keys = new Set(repo.map(e => e.key));
    return [...repo, ...entries('user').filter(e => !keys.has(e.key))];
}
