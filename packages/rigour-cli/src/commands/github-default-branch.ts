/**
 * The repository's default branch, for `rigour setup --github`: the learn workflow's push filter names it, so a push to
 * any other branch starts no run at all. Asked of git first (origin/HEAD, no network), then of the `gh` login when git
 * does not know; when neither answers, `main` is assumed and setup says so.
 *
 * The name is written into YAML, so it must be a plain branch name: letters, digits and `._/-`, no glob character
 * GitHub's filter would read as a pattern. A source that answers with anything else is refused, never replaced by a
 * guess: a filter naming the wrong branch would quietly never learn.
 */
import { ghOfflineRefusal } from '@rigour-labs/core';
import type { Run } from './setup-github.js';

export type DefaultBranchSource = 'origin/HEAD' | 'gh' | 'assumed';

export type DefaultBranch =
    | { ok: true; branch: string; source: DefaultBranchSource }
    | { ok: false; reason: string };

/** The branch `rigour setup --github` assumes when neither git nor gh can name the default branch. */
const ASSUMED_DEFAULT_BRANCH = 'main';

const SAFE_BRANCH = /^[A-Za-z0-9](?:[A-Za-z0-9._/-]{0,253}[A-Za-z0-9_])?$/;

/** A branch name safe to write into a workflow's YAML and GitHub's branch filter, as a literal name. */
export function isSafeBranchName(name: string): boolean {
    return SAFE_BRANCH.test(name) && !name.includes('..') && !name.includes('//') && !name.endsWith('.lock');
}

/** origin's default branch, as git knows it (`refs/remotes/origin/HEAD`). */
function fromGit(cwd: string, run: Run): string | undefined {
    const ref = run('git', ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], cwd);
    const name = ref.stdout.trim();
    return ref.code === 0 && name.startsWith('origin/') ? name.slice('origin/'.length) : undefined;
}

/** The default branch the `gh` login sees for this repository, when gh is installed and logged in. */
function fromGh(cwd: string, run: Run): string | undefined {
    if (ghOfflineRefusal(['repo'], cwd)) return undefined; // offline: not asked, so `main` is assumed and setup says so
    const r = run('gh', ['repo', 'view', '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'], cwd);
    const name = r.stdout.trim();
    return r.code === 0 && name ? name : undefined;
}

export function detectDefaultBranch(cwd: string, run: Run): DefaultBranch {
    const sources: [Exclude<DefaultBranchSource, 'assumed'>, () => string | undefined][] = [
        ['origin/HEAD', () => fromGit(cwd, run)],
        ['gh', () => fromGh(cwd, run)],
    ];
    for (const [source, ask] of sources) {
        const branch = ask();
        if (branch === undefined) continue;
        if (!isSafeBranchName(branch)) {
            return { ok: false, reason: `The default branch ${JSON.stringify(branch)} (from ${source}) is not a plain branch name (letters, digits and ._/-) that can be written into the learn workflow's branch filter` };
        }
        return { ok: true, branch, source };
    }
    return { ok: true, branch: ASSUMED_DEFAULT_BRANCH, source: 'assumed' };
}
