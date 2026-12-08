/**
 * The guard at every place Rigour keeps something about a repository (its local store rows, its per-repository state,
 * its .rigour folder's records, what goes to the team): kept only when the repository is this run's profile's. Part of
 * the profile module (profile.ts re-exports it), in a file of its own for size.
 */
import fs from 'fs';
import path from 'path';
import { hookProfileConflict, profilesPath } from './profile.js';

const own = new Map<string, boolean>();
let dropped = 0;

/**
 * The guard at every place Rigour keeps something about a repository (its local store rows, its per-repository state,
 * its .rigour folder's records, the team queue): true when `root` belongs to the profile this process applied (or both
 * to none, or a RIGOUR_HOME you set turned profiles off). Otherwise the caller drops the write; this counts it
 * (droppedWrites) and, with RIGOUR_DEBUG set, says so. A checkout profiles claim equally is never this run's.
 */
export function assertOwnRepository(root: string): boolean {
    // Whatever can change the answer while a server runs: the profiles file and the repository's remote (.git/config).
    const key = [realOrResolved(root), process.env.RIGOUR_PROFILE ?? '', process.env.RIGOUR_HOME ?? '', profilesPath(), modified(profilesPath()), modified(gitConfigOf(root))].join('\u0000');
    if (!own.has(key)) own.set(key, hookProfileConflict(root) === null);
    if (own.get(key)) return true;
    dropped++;
    if (process.env.RIGOUR_DEBUG) process.stderr.write(`[rigour debug] not kept: ${root} is not this run's profile's repository\n`);
    return false;
}

/** A file's modification time, or 0 when it is missing. */
function modified(file: string | undefined): number {
    try {
        return file ? fs.statSync(file).mtimeMs : 0;
    } catch {
        return 0;
    }
}

/** The .git/config of the repository holding `root`, found by walking up, without running git: a cheap cache key. */
function gitConfigOf(root: string): string | undefined {
    for (let dir = realOrResolved(root); ; dir = path.dirname(dir)) {
        const dotGit = path.join(dir, '.git');
        if (fs.existsSync(dotGit)) return fs.statSync(dotGit).isDirectory() ? path.join(dotGit, 'config') : dotGit;
        if (path.dirname(dir) === dir) return undefined;
    }
}

/** How many writes assertOwnRepository dropped in this process. */
export function droppedWrites(): number {
    return dropped;
}

/** The real path, or the resolved one when it does not exist (yet). */
function realOrResolved(dir: string): string {
    try {
        return fs.realpathSync.native(dir);
    } catch {
        return path.resolve(dir);
    }
}
