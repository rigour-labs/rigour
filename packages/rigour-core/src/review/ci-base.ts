/**
 * The base a CI run compares this checkout's rigour.yml with under RIGOUR_OFFLINE=1, when the command was given none
 * (a plain `rigour check`, MCP rigour_check, the hooks). An address in rigour.yml is used when the base names the same
 * one (config-at-base.ts):
 * - a checkout of the base branch's own commit (GitHub's pull_request_target, whose checkout is the base unless the
 *   workflow checks out the pull request) is its own base;
 * - a pull request: its target branch, from the CI's own variable, at origin; the base is the merge-base with HEAD;
 * - otherwise the repository's default branch (origin/HEAD, else the CI's event or variable): a run on that branch
 *   itself (a push to it) is its own base, any other branch is compared at the merge-base.
 * When the base cannot be found, the run gets no ref and a reason that names what is missing and how to fetch it.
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

/** Why the base is missing and how to fetch it, for a branch Rigour knows but whose commits are not here. */
function notFetched(what: string, branch: string): string {
    return `${what} ${branch} was not fetched (a shallow clone); fetch it before the run: check out with full history (actions/checkout with fetch-depth: 0) or run git fetch origin ${branch}`;
}

/** The commit HEAD and `branch` share, or a reason the base is missing (`what` names the branch's role). */
function mergeBaseWith(cwd: string, branch: string, what: string): ConfigBase {
    const commit = branchCommit(cwd, branch);
    if (!commit) return { hint: notFetched(what, branch) };
    const base = git(cwd, ['merge-base', 'HEAD', commit]);
    return base ? { ref: base } : { hint: `HEAD shares no history with ${what} ${branch} (a shallow clone or unrelated history); check out with full history (actions/checkout with fetch-depth: 0)` };
}

/** The base for a CI run given none: the base branch's own commit, or the merge-base with the target or default branch. */
export function ciConfigBase(cwd: string, env: Env = process.env): ConfigBase {
    const head = git(cwd, ['rev-parse', 'HEAD']);
    // pull_request_target checks out the base branch's commit (GITHUB_SHA) unless told otherwise: then it is the base.
    if (head && env.GITHUB_EVENT_NAME === 'pull_request_target' && env.GITHUB_SHA?.trim() === head) return { ref: head };
    const target = PR_TARGET.map(name => branchName(env[name])).find(Boolean);
    if (target) return mergeBaseWith(cwd, target, "the pull request's target branch");
    const main = defaultBranch(cwd, env);
    if (!main) {
        return { hint: "the repository's default branch is not known here (no origin/HEAD, CI event or CI_DEFAULT_BRANCH); fetch it and set origin's HEAD before the run: git fetch origin <branch> && git remote set-head origin <branch>" };
    }
    // A run on the default branch itself (a push to it): its committed rigour.yml is the team's.
    const built = BUILT_BRANCH.map(name => branchName(env[name])).find(Boolean);
    if (head && built === main) return { ref: head };
    return mergeBaseWith(cwd, main, 'the default branch');
}
