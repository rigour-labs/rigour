/**
 * What stands between a command and the git source it was asked to read, said in one line a person can act on, before
 * git's own plumbing error ("fatal: Not a valid object name origin/main") reaches them: not a git repository, a branch
 * with no commits, a base ref that is not here (with the repository's default branch and the command to run instead),
 * or a base that shares no history with this branch.
 */
import { spawnSync } from 'child_process';

/** The refs tried, in order, when the repository does not say which branch is its default (origin/HEAD). */
const DEFAULT_CANDIDATES = ['origin/main', 'origin/master', 'main', 'master'];

function git(cwd: string, args: string[]): { ok: boolean; out: string } {
    const run = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000 });
    return { ok: run.status === 0, out: (run.stdout ?? '').trim() };
}

/** Whether `cwd` is inside a git work tree. */
export function isGitRepository(cwd: string): boolean {
    const inside = git(cwd, ['rev-parse', '--is-inside-work-tree']);
    return inside.ok && inside.out === 'true';
}

/** Whether `ref` names a commit here. */
function isCommit(cwd: string, ref: string): boolean {
    return git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).ok;
}

/**
 * The ref a review of this repository's branches is best compared with: origin's default branch (origin/HEAD), else the
 * first of origin/main, origin/master, main and master that exists. Undefined outside git or when none exists.
 */
export function defaultBaseRef(cwd: string): string | undefined {
    const head = git(cwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
    if (head.ok && head.out && isCommit(cwd, head.out)) return head.out;
    return DEFAULT_CANDIDATES.find(ref => isCommit(cwd, ref));
}

export interface GitSourceOptions {
    /** The base ref the command was given (`--base`), if any. */
    base?: string;
    /** The command as the person typed it, for the suggestion: `rigour review`. */
    command?: string;
    /** What else the command could read instead of git, for the not-a-repository line: `--diff <file>`. */
    otherwise?: string;
}

/** Why the command cannot read its change from git here, as one line; undefined when it can. */
export function gitSourceProblem(cwd: string, options: GitSourceOptions = {}): string | undefined {
    const command = options.command ?? 'rigour review';
    if (!isGitRepository(cwd)) {
        return `${command} needs a git repository: run it inside one${options.otherwise ? `, or pass ${options.otherwise}` : ''}.`;
    }
    const base = options.base;
    if (base === undefined) return undefined;
    if (!isCommit(cwd, 'HEAD')) {
        return `This repository has no commits yet, so there is nothing to compare with ${base}. Review your uncommitted work with: ${command}`;
    }
    if (!isCommit(cwd, base)) {
        const suggested = defaultBaseRef(cwd);
        if (suggested && suggested !== base) {
            return `${base} is not a branch or commit in this repository. Its default branch looks like ${suggested}: ${command} --base ${suggested}`;
        }
        return `${base} is not a branch or commit in this repository, and it has no main or master branch. Name the branch you will merge into (git branch -a lists them): ${command} --base <branch>`;
    }
    if (!git(cwd, ['merge-base', base, 'HEAD']).ok) {
        return `This branch shares no history with ${base} (a shallow clone, or unrelated histories). Fetch the full history (git fetch --unshallow) or compare with another branch: ${command} --base <branch>`;
    }
    return undefined;
}
