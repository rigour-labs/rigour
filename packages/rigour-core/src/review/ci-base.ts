/**
 * The base a CI run compares this checkout's rigour.yml with under RIGOUR_OFFLINE=1, when the command was given none
 * (a plain `rigour check`, MCP rigour_check, the hooks): in CI the checkout can be a pull request's, so its own
 * addresses are not trusted on their word (config-at-base.ts).
 * - A pull request: its target branch, from the CI's own variable, at origin; the base is the merge-base with HEAD.
 * - Otherwise: the repository's default branch (origin/HEAD, else the CI's event or variable). A run on that branch
 *   itself (a push to main) is its own base: what is committed there is the team's.
 * When none can be found (a shallow clone, the ref not fetched), the run gets no ref, and the refusal names the fix.
 */
import fs from 'fs';
import { spawnSync } from 'child_process';
import type { ConfigBase } from './config-at-base.js';

type Env = Record<string, string | undefined>;

/** The variables CI services set to a pull request's target branch. */
const PR_TARGET = ['GITHUB_BASE_REF', 'CI_MERGE_REQUEST_TARGET_BRANCH_NAME', 'BITBUCKET_PR_DESTINATION_BRANCH', 'SYSTEM_PULLREQUEST_TARGETBRANCH', 'CHANGE_TARGET', 'BUILDKITE_PULL_REQUEST_BASE_BRANCH'];
/** The variables CI services set to the branch being built. */
const BUILT_BRANCH = ['GITHUB_REF_NAME', 'CI_COMMIT_BRANCH', 'BITBUCKET_BRANCH', 'BUILD_SOURCEBRANCHNAME', 'BRANCH_NAME', 'BUILDKITE_BRANCH'];

/** A branch name git may be given as a ref: no option, no range, no refs/heads/ prefix (stripped). */
function branchName(value: string | undefined): string | undefined {
    const name = value?.trim().replace(/^refs\/heads\//, '');
    return name && !name.startsWith('-') && !name.includes('..') && /^[\w./-]+$/.test(name) && name !== 'false' ? name : undefined;
}

function git(cwd: string, args: string[]): string | undefined {
    const run = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000 });
    return run.status === 0 ? run.stdout.trim() || undefined : undefined;
}

/** The first commit among origin's and the local copy of `branch`, or undefined when neither was fetched. */
function branchCommit(cwd: string, branch: string): string | undefined {
    return [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`].map(ref => git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).find(Boolean);
}

/** The repository's default branch: origin/HEAD, else what the CI says (GitHub's event, GitLab's variable). */
function defaultBranch(cwd: string, env: Env): string | undefined {
    const head = git(cwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
    if (head?.startsWith('origin/')) return branchName(head.slice('origin/'.length));
    try {
        const event = env.GITHUB_EVENT_PATH ? JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8')) : undefined;
        const fromEvent = branchName(event?.repository?.default_branch);
        if (fromEvent) return fromEvent;
    } catch {
        // No readable event: the next source.
    }
    return branchName(env.CI_DEFAULT_BRANCH);
}

/** What to do when the base cannot be found: fetch it, as the command itself takes no base. */
function fetchHint(branch: string | undefined): string {
    const ref = branch ?? '<default branch>';
    return `fetch the base before the run: check out with full history (actions/checkout with fetch-depth: 0) or run git fetch origin ${ref}`;
}

/** The base for a CI run given none: the merge-base with the pull request's target or the default branch. */
export function ciConfigBase(cwd: string, env: Env = process.env): ConfigBase {
    const target = PR_TARGET.map(name => branchName(env[name])).find(Boolean);
    if (target) {
        const commit = branchCommit(cwd, target);
        const base = commit ? git(cwd, ['merge-base', 'HEAD', commit]) : undefined;
        return base ? { ref: base } : { hint: fetchHint(target) };
    }
    const main = defaultBranch(cwd, env);
    const built = BUILT_BRANCH.map(name => branchName(env[name])).find(Boolean);
    // A run on the default branch itself: its committed rigour.yml is the team's.
    const head = main && built === main ? git(cwd, ['rev-parse', 'HEAD']) : undefined;
    if (head) return { ref: head };
    const commit = main ? branchCommit(cwd, main) : undefined;
    const base = commit ? git(cwd, ['merge-base', 'HEAD', commit]) : undefined;
    return base ? { ref: base } : { hint: fetchHint(main) };
}
