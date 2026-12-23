/**
 * Where an agent's saved notes live (`rigour_remember`), read by recall and by the briefing: `repo` in this checkout's
 * local state (in its git directory), `user` in `~/.rigour/` for every repository. One place, so what an agent saves is
 * what the next one is told.
 */
import fs from 'fs';
import path from 'path';
import { localStatePath } from '../utils/local-state.js';
import { rigourUserDir } from '../utils/user-state.js';
import type { MemoryEntry, MemoryScope } from './recall.js';

export interface MemoryStore {
    memories: Record<string, { value: string; timestamp: string }>;
}

/**
 * False when RIGOUR_USER_MEMORY=off. A process kept apart from the user's other work (a private HOME per employer, a
 * sandbox) then never reads or writes ~/.rigour/memory.json, even if it is started with the real home by mistake.
 */
export function userMemoryEnabled(): boolean {
    return process.env.RIGOUR_USER_MEMORY?.trim().toLowerCase() !== 'off';
}

/** The file a scope's notes are kept in. Its folder is not created here. */
export function memoryFile(cwd: string, scope: MemoryScope): string {
    return scope === 'user' ? path.join(rigourUserDir(), 'memory.json') : localStatePath(cwd, 'memory.json');
}

/** A scope's notes; none when there is no file, it cannot be read as notes, or user memory is off. */
export function readMemoryStore(cwd: string, scope: MemoryScope): MemoryStore {
    if (scope === 'user' && !userMemoryEnabled()) return { memories: {} };
    try {
        const parsed = JSON.parse(fs.readFileSync(memoryFile(cwd, scope), 'utf8'));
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
