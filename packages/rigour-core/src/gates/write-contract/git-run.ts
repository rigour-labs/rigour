/**
 * Running git for the import graph within a deadline, and what identifies the state of a repository the graph was read
 * at: its top level, where the reader stands in it, and the commit checked out.
 *
 * The index is not part of it: the graph is of the files as they are, and `git status` names every file that differs
 * from the commit, staged or not, or that git does not track; those are read again (git-imports.ts). So `git add` never
 * forces a full read, and a new commit (or checkout) does.
 */
import { spawnSync } from 'child_process';
import { LimitReached } from './shape.js';

export const GIT_OUT_OF_TIME = 'importers not searched: git ran past the time allowed';

/** `top`: the repository's top level; `prefix`: where cwd is in it (`sub/dir/`, or empty); `state`: the commit, and the prefix. */
export interface RepositoryKey { top: string; prefix: string; state: string }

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

/** The repository's top level, prefix and state; undefined outside a git repository. */
export function repositoryKey(cwd: string, deadline: number): RepositoryKey | undefined {
    const lines = git(cwd, ['rev-parse', '--show-toplevel', '--show-prefix'], deadline)?.split('\n');
    if (!lines || lines.length < 2) return undefined;
    const head = git(cwd, ['rev-parse', '-q', '--verify', 'HEAD'], deadline, [1])?.trim() || 'no commit';
    return { top: lines[0], prefix: lines[1], state: `${head}\u0000${lines[1]}` };
}
