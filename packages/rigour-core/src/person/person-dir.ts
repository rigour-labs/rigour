/**
 * Where what a person decided on this machine is kept: outside the repository (utils/user-state.ts), one folder for the
 * repository whichever worktree or subfolder asks, so a decision made in one worktree holds in the next.
 *
 * It is a guard against an agent deciding for a person in passing, not a wall: an agent that runs as the same user could
 * write here too. A review that reads the base alone (`--independent --base`, CI) is the one a change cannot steer.
 */
import fs from 'fs';
import path from 'path';
import { withFileLock, writeJsonAtomic } from '../utils/file-lock.js';
import { commonGitDir } from '../utils/local-state.js';
import { repoStateDir } from '../utils/user-state.js';

export const personDir = (cwd: string): string => repoStateDir(commonGitDir(cwd) ?? cwd);

/** One file of the person's folder, as `usable` reads it; `empty` when it is absent or not what it should be. */
export function readPersonFile<T>(cwd: string, name: string, usable: (read: unknown) => T | undefined, empty: T): T {
    try {
        return usable(JSON.parse(fs.readFileSync(path.join(personDir(cwd), name), 'utf8'))) ?? empty;
    } catch {
        return empty;
    }
}

/** A write an agent's sandbox refused (Codex lets a command write to its workspace only), said with the way on. */
function refusedWrite(error: unknown, file: string): unknown {
    const code = (error as NodeJS.ErrnoException)?.code ?? '';
    return /^(?:EPERM|EACCES|EROFS)$/.test(code) ? new Error(`This is kept outside the repository, in ${path.dirname(file)}, where this shell may not write (${code}). An agent in a sandbox: ask for approval to run the same command outside it.`) : error;
}

/** Reads, changes and writes one file of the person's folder under its lock; only this user can read it. */
export function changePersonFile<T, R>(cwd: string, name: string, read: () => T, change: (value: T) => R): R {
    const file = path.join(personDir(cwd), name);
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        return withFileLock(file, `Rigour's ${name}`, () => {
            const value = read();
            const result = change(value);
            writeJsonAtomic(file, value, 0o600);
            return result;
        });
    } catch (error) {
        throw refusedWrite(error, file);
    }
}
