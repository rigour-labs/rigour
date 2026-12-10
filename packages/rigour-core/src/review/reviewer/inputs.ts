/**
 * What the reviewer works from, gathered before any model runs: the pull request (found by
 * branch first, since at push time the commit is not on the forge yet; by commit for a detached
 * checkout such as a backtest; only a number counts), every human review and inline comment
 * (bots and the author excluded; everything from `reviewsBefore` on hidden for a backtest), the
 * description, the diff written to a file (a reviewer whose shell is sandboxed still reads it,
 * and no reviewer spends turns paging it), and whether HEAD merges the base in.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { GH_TIMEOUT_MS, parseJsonArrays, type Exec } from './exec.js';
import { ghChildEnv } from '../../utils/github-offline.js';
import { ruleSource } from '../../review-learning/rule-source.js';
import type { Approval, LabelledPoint } from './verdict.js';

export interface PullRequest {
    number: number;
    state: 'open' | 'closed' | 'merged';
    draft: boolean;
    author: string;
    body: string;
    title?: string;
}

export interface HumanReviews {
    /** As the reviewer reads them, oldest first, inline comments after; `none` when there are none. */
    markdown: string;
    /** Changes when a review or comment is added or edited: part of the verdict fingerprint. */
    key: string;
    count: number;
    /** Each person's approval, in time order: every point that person raised before it is settled. */
    approvals: Approval[];
    /** The points each review put under a severity heading of its own ("Blocking", "Should fix", "Nits"). */
    labels: LabelledPoint[];
    /** `<login>, <date> (<n> reviews)` of the latest, for the report. */
    label?: string;
}

type Gh = (args: string[]) => ReturnType<Exec>;

export function ghFor(cwd: string, exec: Exec, env: Record<string, string> | undefined): Gh {
    // Offline, the GitHub Enterprise host the remotes agree on, as the reviewer's offline check judged it (ghChildEnv).
    const host = ghChildEnv(cwd);
    const withHost = host.GH_HOST ? { ...host, ...env } : env;
    return args => exec('gh', args, { cwd, timeoutMs: GH_TIMEOUT_MS, env: withHost });
}

const PR_FIELDS = 'number,state,isDraft,author,body,title';

/**
 * The description as it read at `at` (a backtest's review time): GitHub keeps every version in
 * `userContentEdits`, the first being the text at creation. Undefined when it cannot be read, so a
 * caller never falls back to today's text, which may describe code written after the review.
 */
export async function bodyAsOf(gh: Gh, pr: number, at: string): Promise<string | undefined> {
    const query = 'query($owner:String!,$repo:String!,$pr:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$pr){body lastEditedAt userContentEdits(first:100){totalCount nodes{editedAt diff}}}}}';
    const read = await gh(['api', 'graphql', '-f', `query=${query}`, '-F', 'owner={owner}', '-F', 'repo={repo}', '-F', `pr=${pr}`]);
    if (read.exitCode !== 0) return undefined;
    try {
        const node = JSON.parse(read.stdout)?.data?.repository?.pullRequest;
        if (!node) return undefined;
        if (!node.lastEditedAt || node.lastEditedAt < at) return String(node.body ?? '');
        const edits: Array<{ editedAt: string; diff: string | null }> = node.userContentEdits?.nodes ?? [];
        if ((node.userContentEdits?.totalCount ?? 0) > edits.length) return undefined; // older versions beyond the page: unknown
        const before = edits.filter(e => e.editedAt < at && typeof e.diff === 'string').sort((a, b) => (a.editedAt < b.editedAt ? 1 : -1))[0];
        return before?.diff ?? undefined;
    } catch {
        return undefined;
    }
}

/** The pull request for the branch (or the one named, or the one the commit is on), or none, or why it could not be read. */
export async function findPullRequest(gh: Gh, branch: string, head: string, named: number | undefined): Promise<{ pr?: PullRequest; error?: string }> {
    if (named !== undefined) return viewPullRequest(gh, String(named));
    if (branch !== 'HEAD') {
        const byBranch = await viewPullRequest(gh, branch);
        if (byBranch.pr || !byBranch.error) return byBranch;
        if (!/no pull requests? found|could not resolve/i.test(byBranch.error)) return byBranch;
    }
    const byCommit = await gh(['api', `repos/{owner}/{repo}/commits/${head}/pulls`, '-q', '.[0].number']);
    if (byCommit.exitCode !== 0) return branch === 'HEAD' ? { error: `could not look up the pull request for ${head.slice(0, 9)}: ${byCommit.stderr.trim()}` } : {};
    const number = byCommit.stdout.trim();
    return /^\d+$/.test(number) ? viewPullRequest(gh, number) : {};
}

async function viewPullRequest(gh: Gh, selector: string): Promise<{ pr?: PullRequest; error?: string }> {
    const result = await gh(['pr', 'view', selector, '--json', PR_FIELDS]);
    if (result.exitCode !== 0) {
        const message = result.stderr.trim() || result.stdout.trim();
        return /no pull requests? found/i.test(message) ? {} : { error: `could not read the pull request for ${selector}: ${message.slice(0, 200)}` };
    }
    try {
        const parsed = JSON.parse(result.stdout);
        if (!Number.isInteger(parsed.number)) return { error: `gh returned no pull request number for ${selector}` };
        return { pr: { number: parsed.number, state: String(parsed.state ?? '').toLowerCase() as PullRequest['state'], draft: !!parsed.isDraft, author: String(parsed.author?.login ?? ''), body: String(parsed.body ?? ''), ...(parsed.title ? { title: String(parsed.title) } : {}) } };
    } catch {
        return { error: `gh returned something other than a pull request for ${selector}: ${result.stdout.slice(0, 120)}` };
    }
}

/** Written by a person: not a bot, and not the pull request's author answering their own review. */
export function isHuman(item: any, author: string): boolean {
    return !!item?.user && item.user.type !== 'Bot' && !/\[bot\]$/.test(item.user.login) && item.user.login !== author;
}

/** Every review by a person and every inline comment by a person, hidden from `reviewsBefore` on. */
export async function humanReviews(gh: Gh, pr: PullRequest, reviewsBefore: string | undefined): Promise<{ reviews?: HumanReviews; error?: string }> {
    const reviews = await gh(['api', `repos/{owner}/{repo}/pulls/${pr.number}/reviews`, '--paginate']);
    if (reviews.exitCode !== 0) return { error: `could not read the reviews of pull request ${pr.number}: ${reviews.stderr.trim().slice(0, 200)}` };
    const comments = await gh(['api', `repos/{owner}/{repo}/pulls/${pr.number}/comments`, '--paginate']);
    if (comments.exitCode !== 0) return { error: `could not read the comments of pull request ${pr.number}: ${comments.stderr.trim().slice(0, 200)}` };
    const human = (x: any) => isHuman(x, pr.author);
    const before = (at: unknown) => !reviewsBefore || (typeof at === 'string' && at < reviewsBefore);
    const worded = (r: any) => !!String(r.body ?? '').trim();
    // A review with words carries points. An approval without any carries none, and still settles every point its
    // author raised before it: left out, the judge would see the points and never the approval that closed them.
    const rounds = parseJsonArrays(reviews.stdout).filter((r: any) => human(r) && (worded(r) || r.state === 'APPROVED') && before(r.submitted_at));
    const inline = parseJsonArrays(comments.stdout).filter((c: any) => human(c) && before(c.created_at));
    const approvals: Approval[] = rounds.filter((r: any) => r.state === 'APPROVED').map((r: any) => ({ login: String(r.user.login), at: String(r.submitted_at), commit: String(r.commit_id ?? '') }));
    let markdown = rounds.map((r: any) => `## Review by ${r.user.login}, ${r.submitted_at}, ${r.state} (on ${String(r.commit_id ?? '').slice(0, 9)})\n\n${worded(r) ? String(r.body).trim() : `(approved without comment: every point ${r.user.login} raised before this is settled)`}\n`).join('\n');
    if (inline.length) markdown += `\n## Inline comments\n${inline.map((c: any) => `- ${c.created_at} ${c.path}:${c.line ?? c.original_line ?? '?'}: ${String(c.body ?? '').trim()}`).join('\n')}\n`;
    const latest = rounds.at(-1);
    const count = rounds.filter(worded).length;
    return {
        reviews: {
            markdown: markdown || 'none\n',
            key: [...rounds.map((r: any) => `${r.id},${r.submitted_at},${r.commit_id},${r.state}`), ...inline.map((c: any) => `${c.id},${c.updated_at}`)].join('|'),
            count,
            approvals,
            labels: rounds.filter(worded).flatMap((r: any) => severityLabels(String(r.body), String(r.user.login), String(r.submitted_at))),
            ...(latest ? { label: `${latest.user.login}, ${latest.submitted_at} (${count} review${count === 1 ? '' : 's'})` } : {}),
        },
    };
}

/** The severity a heading names: "Blocking", "Should fix", "Nits" and their usual spellings, alone on the line. */
function headingSeverity(line: string): LabelledPoint['severity'] | undefined {
    const bare = line.replace(/[#*_:`>]/g, ' ').replace(/\(\d+\)/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!bare || bare.split(' ').length > 3) return undefined;
    if (/^(blocking|blockers?|must fix|must-fix)$/.test(bare)) return 'blocking';
    if (/^(should fix|should-fix|should)$/.test(bare)) return 'should-fix';
    if (/^(nits?|non blocking|non-blocking|minor|optional)$/.test(bare)) return 'non-blocking';
    return undefined;
}

/** Each bullet or numbered line under a severity heading of the review, with that heading's severity. */
function severityLabels(body: string, login: string, at: string): LabelledPoint[] {
    const out: LabelledPoint[] = [];
    let severity: LabelledPoint['severity'] | undefined;
    for (const line of body.split('\n')) {
        const heading = headingSeverity(line);
        if (heading) {
            severity = heading;
            continue;
        }
        if (/^\s{0,3}#{1,6}\s/.test(line)) severity = undefined; // another heading ends the section
        // A bullet, a numbered line, or a numbered line set in bold or underline ("**1. The column is NOT NULL.**"), which is
        // how many reviewers title a point before its evidence.
        const item = /^\s*(?:\*\*|__)?\s*(?:[-*+]|\d+[.)])\s+(.+?)\s*(?:\*\*|__)?\s*$/.exec(line);
        if (severity && item) out.push({ login, at, severity, text: item[1].replace(/\*\*|__/g, '').trim() });
    }
    return out;
}

/** The repository's root rules files as the reviewer reads them (at `ref` for an independent review): part of its cache key. */
export function rulesText(cwd: string, ref?: string): string {
    const source = ruleSource(cwd, ref);
    // REVIEW.md only when there is one: a repository without it keeps the key it had, and its cached verdicts.
    const review = source.read('REVIEW.md');
    return [...['AGENTS.md', 'CLAUDE.md'].map(name => source.read(name) ?? ''), ...(review === undefined ? [] : [review])].join('\n');
}

export function sha(parts: string[]): string {
    return createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16);
}

/** True when HEAD is a merge whose second parent is on the base: the branch merged main in. */
export async function mergesBaseIn(cwd: string, baseSha: string, exec: Exec): Promise<boolean> {
    const parents = (await exec('git', ['rev-list', '--parents', '-n1', 'HEAD'], { cwd, timeoutMs: GH_TIMEOUT_MS })).stdout.trim().split(/\s+/);
    if (parents.length <= 2) return false;
    return (await exec('git', ['merge-base', '--is-ancestor', 'HEAD^2', baseSha], { cwd, timeoutMs: GH_TIMEOUT_MS })).exitCode === 0;
}

/** Added and removed lines between two commits. */
export async function linesChanged(cwd: string, from: string, to: string, exec: Exec): Promise<number> {
    const numstat = (await exec('git', ['diff', '--numstat', `${from}..${to}`], { cwd, timeoutMs: GH_TIMEOUT_MS })).stdout;
    return numstat.split('\n').reduce((sum, line) => {
        const [added, removed] = line.split('\t');
        return sum + (Number(added) || 0) + (Number(removed) || 0);
    }, 0);
}
