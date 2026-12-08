/**
 * Running git for the import graph within a deadline, and what identifies the state of a repository the graph was read
 * at: its top level, the commit checked out, and the index (any `git add`, commit or checkout rewrites it).
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { LimitReached } from './shape.js';

export const GIT_OUT_OF_TIME = 'importers not searched: git ran past the time allowed';

export interface RepositoryKey { top: string; state: string }

/**
 * The command's output; undefined when it fails (an exit code in `empty` is an empty result). Out of time, before it
 * starts or while it runs, a limit is reached. It never takes git's optional locks, so reading leaves the index as it was.
 */
export function git(cwd: string, args: string[], deadline: number, empty: number[] = []): string | undefined {
    const timeout = deadline - Date.now();
    if (timeout <= 0) throw new LimitReached(GIT_OUT_OF_TIME);
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') throw new LimitReached(GIT_OUT_OF_TIME);
    if (result.status === 0) return result.stdout;
    return result.status !== null && empty.includes(result.status) ? '' : undefined;
}

/** The repository's top level and state; undefined outside a git repository. */
export function repositoryKey(cwd: string, deadline: number): RepositoryKey | undefined {
    const paths = git(cwd, ['rev-parse', '--show-toplevel', '--git-path', 'index'], deadline)?.trim().split('\n');
    if (!paths || paths.length < 2) return undefined;
    const head = git(cwd, ['rev-parse', '-q', '--verify', 'HEAD'], deadline, [1])?.trim() ?? '';
    const index = statOf(path.resolve(cwd, paths[1]));
    return { top: paths[0], state: [head, index ? `${index.size}:${index.mtimeMs}` : 'no index'].join('\u0000') };
}

function statOf(file: string): fs.Stats | undefined {
    try {
        return fs.statSync(file);
    } catch {
        return undefined;
    }
}
