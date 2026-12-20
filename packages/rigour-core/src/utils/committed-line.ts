/**
 * Whether a line of a file is in a commit: what decides if a credential on it is already in the repository's history
 * (rotate it) or only in the working tree (take it out before committing). Asked of `git blame` for that one line:
 * an uncommitted line blames to the all-zero commit, an untracked file has no blame at all.
 */
import { spawnSync } from 'child_process';

const UNCOMMITTED = /^0{40}(?:0{24})?\b/;

/** true: the line is in a commit; false: it is not (new or edited, or the file is untracked); undefined: not known (no git). */
export function isLineCommitted(cwd: string, file: string, line: number): boolean | undefined {
    if (!Number.isInteger(line) || line < 1) return undefined;
    const inside = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd, encoding: 'utf8', timeout: 5_000 });
    if (inside.status !== 0) return undefined;
    const blame = spawnSync('git', ['blame', '--porcelain', '-L', `${line},${line}`, '--', file], { cwd, encoding: 'utf8', timeout: 10_000 });
    if (blame.status !== 0) return false; // untracked, or no commit yet
    return !UNCOMMITTED.test(blame.stdout);
}
