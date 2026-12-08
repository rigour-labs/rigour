/**
 * What the write contract may read. Every run reads at most `MAX_READ_MB` of one file: past it, a file is not read
 * whole. An independent or CI review reads a checkout it does not trust, so there a file is read only when it is a
 * regular file inside the repository (a link is followed only within it): anything else is refused, and the check
 * fails closed (index.ts), never silently judging less. A file past the cap that the change did not touch (a seed the
 * base already had) is no attempt by the change: it is left out with a note, the rest read, in every run.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { pathKey } from './path-key.js';

export const MAX_READ_MB = 20;
const MAX_READ_BYTES = MAX_READ_MB * 1024 * 1024;

/** A file an untrusted review refuses to read: the run errors on it, so a change cannot turn a block into a pass. */
export class Refused extends Error {
    constructor(readonly reason: string) {
        super(`not read in an independent or CI review: ${reason}`);
    }
}

/** Why a file is not read; `large`: only that it is past the cap. */
export interface Unread { reason: string; large: boolean }

/** Why this file (relative to `cwd`) is not read; undefined when it may be. `untrusted`: also confined to the repository. */
export function unread(cwd: string, file: string, untrusted: boolean): Unread | undefined {
    const shown = `\`${file.split(path.sep).join('/')}\``;
    try {
        const real = fs.realpathSync.native(path.resolve(cwd, file));
        if (untrusted && !within(repositoryRoot(cwd), real)) return { reason: `${shown} leads outside the repository`, large: false };
        const stat = fs.statSync(real);
        if (!stat.isFile()) return { reason: `${shown} is not a regular file`, large: false };
        return stat.size > MAX_READ_BYTES ? { reason: `${shown} is over ${MAX_READ_MB} MB`, large: true } : undefined;
    } catch (error) {
        return untrusted ? { reason: `${shown} could not be read (${(error as NodeJS.ErrnoException).code ?? 'error'})`, large: false } : undefined;
    }
}

/** Whether an untrusted review refuses a file it does not read: always, but past the cap only when the change touched it. */
export function refuses(found: Unread, touched: boolean): boolean {
    return !found.large || touched;
}

/** Under an untrusted review, refuses the first of these files that may not be read (`touched`: the change's own). */
export function refuseUnconfined(cwd: string, files: string[], untrusted: boolean, touched: boolean): void {
    if (!untrusted) return;
    for (const file of files) {
        const found = unread(cwd, file, true);
        if (found && refuses(found, touched)) throw new Refused(found.reason);
    }
}

/**
 * Whether the change touched this file: named in its scope, or (a review with a trusted base) different from the base,
 * which also counts a file git shows only as binary, with no changed lines.
 */
export function touchedBy(cwd: string, file: string, scope: ReadonlySet<string>, base: string | undefined): boolean {
    if (scope.has(file)) return true;
    return !!base && spawnSync('git', ['diff', '--quiet', base, '--', file], { cwd, timeout: 5000 }).status !== 0;
}

const roots = new Map<string, string>();

/**
 * The repository's top level, or `cwd` itself outside a git repository: its real path as the system names it (on
 * Windows, git gives forward slashes, and a temp folder can be a short `RUNNER~1` name; the native real path is long).
 */
function repositoryRoot(cwd: string): string {
    const known = roots.get(cwd);
    if (known) return known;
    const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', timeout: 5000 });
    const root = fs.realpathSync.native(result.status === 0 && result.stdout.trim() ? result.stdout.trim() : cwd);
    roots.set(cwd, root);
    return root;
}

/**
 * Whether `file` is inside `root` (not the root itself): both in one form (pathKey: forward slashes, upper-case drive),
 * and on Windows, whose paths ignore case, compared without it.
 */
export function within(root: string, file: string, paths: Parameters<typeof pathKey>[1] = path, platform: NodeJS.Platform = process.platform): boolean {
    const fold = (key: string) => (platform === 'win32' ? key.toLowerCase() : key);
    const top = fold(pathKey(root, paths)).replace(/\/$/, '');
    return fold(pathKey(file, paths)).startsWith(`${top}/`);
}
