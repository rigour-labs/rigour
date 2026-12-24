/**
 * `rigour review-post`: post a `rigour review --json` report on a pull request.
 *
 * The PR bot is the safety net behind the pre-PR review, so it stays quiet:
 * at most `--max-comments` inline comments (default 2), the most severe
 * first, each posted once across pushes, and one summary comment that is
 * edited in place on every push rather than re-posted. A comment whose finding
 * is gone is answered and, where the token may, closed (review-post-threads.ts).
 */
import { reviewerFindings, sourceOf, type ReportItem } from './review-post-reviewer.js';
import { answered, closeFixed, closeAnswered, ownThreads, reportedAgain, SOURCE_MARKER } from './review-post-threads.js';
import { GitHubForge, type Forge } from './review-post-forge.js';
import { SUMMARY_MARKER, summaryBody } from './review-post-summary.js';
import { withoutMentions } from './review-post-mentions.js';
import { type TestComparison, githubApiOfflineRefusal, type Readiness, type ReviewRecord } from '@rigour-labs/core';
import crypto from 'crypto';
import fs from 'fs';

const FINDING_MARKER = (key: string) => `<!-- rigour:finding:${key} -->`;
const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info'];
const PROVENANCE_ORDER = ['security', 'reviewer', 'deep-analysis', 'ai-drift', 'traditional', 'governance'];
/** Who posts with the workflow's GITHUB_TOKEN. Another identity (an app, a PAT) sets RIGOUR_BOT_LOGIN. */
export const DEFAULT_BOT_LOGIN = 'github-actions[bot]';

export interface ReportFinding {
    id: string;
    gate: string;
    severity: string;
    provenance: string;
    message: string;
    file: string;
    line: number | null;
    anchor_line?: number;
    suggestion?: string;
    /** Rigour's stable finding key (rigour dismiss <key>). */
    key?: string;
    /** Its key before keys left out lines and counts, when it differs: a comment posted with it is this finding's. */
    legacy_key?: string;
    /** The checks it came from, as `checks_run` names them. */
    checks?: string[];
    /** false: the team lets nobody dismiss it (a reviewer's finding without review.reviewer.dismissals). */
    dismissable?: boolean;
}

export interface ReviewReport {
    status: string;
    failures: ReportFinding[];
    context_findings?: ReportFinding[];
    file_findings?: ReportFinding[];
    advisory?: ReportFinding[];
    /** The checks that judged this change. A finding of any other that is missing is not gone. */
    checks_run?: string[];
    deep?: { model?: string; cost_usd?: number; router?: { routed: number; functions: number; already_reviewed?: number } };
    dismissed?: number;
    control_files_changed?: string[];
    receipt?: ReportReceipt;
    /** The reviewer's part of `rigour review --json`, when it ran: its record is what the summary shows, its items the inline comments. */
    reviewer?: {
        record?: ReviewRecord | null;
        outcome?: string;
        dismissable?: boolean;
        items?: ReportItem[]; disputed?: ReportItem[]; unverified?: ReportItem[]; notes?: ReportItem[]; advisory?: ReportItem[];
    };
    /** Technically and product ready, and the coverage table (review-readiness.ts); absent in a report from before 7.1. */
    readiness?: Readiness;
    /** Set by review-post itself, never by `rigour review`: the findings went to a check run (review-check-run.ts), not inline. */
    check_run?: { name: string; annotated: number; error?: string };
    test_changes?: TestComparison;
}

/** The quality receipt as `rigour review --json` writes it (review-receipt.ts). */
export interface ReportReceipt {
    functions: number;
    reviewed: number;
    changed_since_review: number;
    low_risk: number;
    not_covered: Array<{ file: string; function: string; line: number; changed_since_review: boolean; lesson?: string }>;
    set_aside: number;
}

export interface PostTarget {
    token: string;
    repo: string;
    pr: number;
    sha: string;
    apiUrl?: string;
    /** Only this account's comments count as Rigour's: anyone can write a hidden marker. */
    botLogin?: string;
}

export type Fetch = (url: string, init?: any) => Promise<{ ok: boolean; status: number; json(): Promise<any>; text(): Promise<string> }>;

export interface PostResult {
    inline: number;
    skippedAlreadyPosted: number;
    summaryUpdated: boolean;
    summary: string;
    /** Comments answered because their finding is gone, and how many of those conversations were closed. */
    fixed: number;
    closed: number;
}

/** Everything that blocks on a line of the change: the checks' findings, and the reviewer's. */
export function lineFindings(report: ReviewReport): ReportFinding[] {
    return rankFindings([...report.failures, ...reviewerFindings(report)].filter(f => f.file && (f.anchor_line ?? f.line)));
}

/** The most severe, most provable findings first; stable for equal ranks. */
export function rankFindings(findings: ReportFinding[]): ReportFinding[] {
    const rank = (f: ReportFinding) => [orderOf(SEVERITY_ORDER, f.severity), orderOf(PROVENANCE_ORDER, f.provenance)];
    return findings.map((f, i) => ({ f, i })).sort((a, b) => {
        const [sa, pa] = rank(a.f);
        const [sb, pb] = rank(b.f);
        return sa - sb || pa - pb || a.i - b.i;
    }).map(x => x.f);
}

/** Same finding across pushes: gate, file and message, not the line (lines move). */
export function findingKey(f: ReportFinding): string {
    if (f.key) return f.key;
    return crypto.createHash('sha256').update(`${f.gate}\u0000${f.file}\u0000${f.message}`).digest('hex').slice(0, 16);
}

export async function postReview(report: ReviewReport, target: PostTarget, maxComments = 2, fetchImpl: Fetch = fetch as unknown as Fetch): Promise<PostResult> {
    return postTo(new GitHubForge(target, fetchImpl), report, maxComments);
}

/** The same on any forge: GitHub's pull requests, or GitLab's merge requests (review-post-gitlab.ts). */
export async function postTo(forge: Forge, report: ReviewReport, maxComments = 2): Promise<PostResult> {
    const threads = ownThreads(await forge.comments(), forge.ours);
    // One answered as gone is not "posted": the finding came back, and gets a comment of its own.
    const live = threads.filter(thread => !answered(thread));
    const posted = new Set(live.map(thread => thread.key));
    const ranked = lineFindings(report);
    // A finding commented on before its key left out the line carries that key too: it is not commented on twice. A
    // judge words the same finding anew on each push, so its comments are matched by place and words.
    const fresh = ranked.filter(f => !posted.has(findingKey(f)) && !(f.legacy_key && posted.has(f.legacy_key)) && !live.some(thread => reportedAgain(thread, f)));
    const inlinePosted = await forge.inline(fresh.slice(0, Math.max(0, maxComments)));
    const { fixed, closed } = await closeFixed(forge, live, report);
    const summary = withoutMentions(summaryBody(report, ranked.length, inlinePosted, ranked.length - fresh.length, forge.rest) + forge.links(report));
    const summaryUpdated = await forge.summary(summary);
    return { inline: inlinePosted, skippedAlreadyPosted: ranked.length - fresh.length, summaryUpdated, summary, fixed, closed };
}

/**
 * An inline comment: the whole body notifies nobody it names (review-post-mentions.ts). `learnsReplies`: `rigour
 * learn-reviews` reads this forge, so a reply there is worth asking for.
 */
export function commentBody(f: ReportFinding, learnsReplies = true): string {
    const anchored = f.anchor_line !== undefined && f.line !== null && f.anchor_line !== f.line ? ` (root cause at line ${f.line})` : '';
    return withoutMentions([
        `**${f.severity.toUpperCase()}** · ${f.gate}${anchored}`,
        '',
        // Never a marker of its own: a model's words may hold one.
        f.message.replaceAll('<!--', '&lt;!--'),
        ...(f.suggestion ? ['', `**Fix:** ${f.suggestion}`] : []),
        '',
        ...(f.dismissable === false ? [] : [`<sub>Not a bug? \`rigour dismiss ${findingKey(f)} --reason "…"\` and commit \`${sourceOf(f) === 'reviewer' ? '.rigour/dismissed-review-items.json' : '.rigour/dismissed.json'}\`: it never comes back.</sub>`]),
        ...(learnsReplies ? ['<sub>Or reply `/rigour not a bug because …`: `rigour learn-reviews` keeps your reason for the team to approve.</sub>'] : []),
        SOURCE_MARKER(f),
        FINDING_MARKER(findingKey(f)),
    ].join('\n'));
}

function orderOf(order: string[], value: string): number {
    const index = order.indexOf(value);
    return index === -1 ? order.length : index;
}

const PAGE_SIZE = 100;
/** 2,000 comments: far past any real pull request, and a bound on what one post can read. */
const MAX_PAGES = 20;

export class GitHub {
    private readonly base: string;

    constructor(private readonly target: PostTarget, private readonly fetchImpl: Fetch) {
        // Offline, judged by the host this call reaches: GITHUB_API_URL's, else api.github.com (core's github-offline.ts).
        const refused = githubApiOfflineRefusal(target.apiUrl);
        if (refused) throw new Error(refused);
        this.base = `${(target.apiUrl || 'https://api.github.com').replace(/\/$/, '')}/repos/${target.repo}`;
    }

    /** Every page of a list, so a long pull request's earlier comments are found and not posted again. */
    async list(path: string): Promise<any[]> {
        const all: any[] = [];
        for (let page = 1; page <= MAX_PAGES; page++) {
            const response = await this.fetchImpl(`${this.base}${path}?per_page=${PAGE_SIZE}&page=${page}`, { headers: this.headers() });
            if (!response.ok) throw new Error(`GitHub ${path}: HTTP ${response.status}`);
            const body = await response.json();
            const items = Array.isArray(body) ? body : [];
            all.push(...items);
            if (items.length < PAGE_SIZE) break;
        }
        return all;
    }

    /** false when GitHub refuses (e.g. a line outside the diff); the summary still goes out. */
    async send(method: string, path: string, body: unknown): Promise<boolean> {
        return (await this.call(method, path, body)).ok;
    }

    /** One request and GitHub's answer, refused or not: the caller says what a refusal means. */
    async call(method: string, path: string, body?: unknown): Promise<{ ok: boolean; status: number; json: any }> {
        const response = await this.fetchImpl(`${this.base}${path}`, { method, headers: this.headers(), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        const json = response.ok ? await response.json().catch(() => ({})) : {};
        return { ok: response.ok, status: response.status, json };
    }

    /** A GraphQL answer's data, or undefined when GitHub refused any of it: closing a conversation has no REST call. */
    async graphql(query: string, variables: Record<string, unknown>): Promise<any> {
        const api = this.target.apiUrl?.replace(/\/$/, '') || 'https://api.github.com';
        // GitHub Enterprise serves REST at /api/v3 and GraphQL beside it.
        const response = await this.fetchImpl(`${api.replace(/\/api\/v3$/, '/api')}/graphql`, { method: 'POST', headers: this.headers(), body: JSON.stringify({ query, variables }) });
        const body = response.ok ? await response.json().catch(() => undefined) : undefined;
        return body?.errors?.length ? undefined : body?.data;
    }

    private headers(): Record<string, string> {
        return { Authorization: `Bearer ${this.target.token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' };
    }
}

/** The pull request number and head commit from a GitHub Actions pull_request event. */
export function targetFromEnv(env: NodeJS.ProcessEnv = process.env): PostTarget {
    const token = env.GITHUB_TOKEN?.trim();
    const repo = env.GITHUB_REPOSITORY?.trim();
    if (!token || !repo || !env.GITHUB_EVENT_PATH) throw new Error('review-post runs in GitHub Actions: GITHUB_TOKEN, GITHUB_REPOSITORY and GITHUB_EVENT_PATH are required.');
    let event: any;
    try {
        event = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
    } catch (error) {
        throw new Error(`Cannot read the GitHub event at ${env.GITHUB_EVENT_PATH}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const pr = Number(event.pull_request?.number);
    const sha = String(event.pull_request?.head?.sha ?? '');
    if (!pr || !sha) throw new Error('review-post needs a pull_request event.');
    return { token, repo, pr, sha, apiUrl: env.GITHUB_API_URL, botLogin: env.RIGOUR_BOT_LOGIN?.trim() || DEFAULT_BOT_LOGIN };
}

/**
 * `as`: `comments` (default), a few inline comments; `check-run`, every finding as an annotation on one check run.
 * `blocking`: with a check run, FAIL and ERROR conclude `failure` (a required check), not `neutral`.
 */
export async function reviewPostCommand(options: { report?: string; maxComments?: string; as?: string; blocking?: boolean; closeThreads?: boolean }): Promise<void> {
    // GitHub's own variables win: a GitHub job may carry GitLab's for another purpose, never the other way round.
    const onGitLab = !!process.env.GITLAB_CI && !process.env.GITHUB_ACTIONS;
    if (onGitLab && (options.closeThreads || (options.as && options.as !== 'comments'))) throw new Error('On GitLab review-post posts threads and closes them itself: leave out --close-threads and --as.');
    if (options.closeThreads) {
        const target = targetFromEnv();
        const closed = await closeAnswered(new GitHubForge(target, fetch as unknown as Fetch));
        console.log(`Closed ${closed} conversation(s) whose finding is gone.`);
        return;
    }
    if (!options.report) throw new Error('review-post needs --report <path>, or --close-threads.');
    if (options.as !== undefined && options.as !== 'comments' && options.as !== 'check-run') throw new Error(`--as is comments or check-run, not "${options.as}"`);
    const report = JSON.parse(fs.readFileSync(options.report, 'utf8')) as ReviewReport & { error?: unknown };
    // `rigour review --json` that could not start writes {"error": ...} and no verdict: say why, post nothing.
    if (!report.status) throw new Error(`The review did not run, so there is nothing to post: ${String(report.error ?? 'the report has no status')}`);
    if (onGitLab) {
        const { gitlabTarget, postToGitLab } = await import('./review-post-gitlab.js');
        return said(await postToGitLab(report, gitlabTarget(), Number(options.maxComments ?? 2)));
    }
    const target = targetFromEnv();
    // Loaded on demand: the check run module builds on this one.
    const run = options.as === 'check-run' ? await (await import('./review-check-run.js')).postCheckRun(report, target, fetch as unknown as Fetch, { blocking: options.blocking }) : undefined;
    if (run?.error) console.error(`Check run: ${run.error}`);
    const result = await postReview(run ? { ...report, check_run: run } : report, target, run ? 0 : Number(options.maxComments ?? 2));
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, result.summary.replace(SUMMARY_MARKER, '') + '\n');
    said(result, run ? `check run ${run.error ? 'with an error' : run.created ? 'created' : 'updated'} (${run.annotated} annotation(s))` : undefined);
}

function said(result: PostResult, where = `${result.inline} inline comment(s)`): void {
    console.log(`Posted ${where}; summary ${result.summaryUpdated ? 'updated' : 'not updated'}.`);
    if (result.fixed) console.log(`${result.fixed} earlier comment(s) answered: their finding is gone; ${result.closed} conversation(s) closed.${result.closed || process.env.GITLAB_CI ? '' : ' Closing one needs `contents: write`: rigour setup --github --close-threads (docs/CI.md).'}`);
}
