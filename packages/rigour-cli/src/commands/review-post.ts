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
import { testChangeLines } from './review-test-changes.js';
import { withoutMentions } from './review-post-mentions.js';
import { type TestComparison, readinessMarkdown, recordLines, githubApiOfflineRefusal, type Readiness, type ReviewRecord } from '@rigour-labs/core';
import crypto from 'crypto';
import fs from 'fs';

const SUMMARY_MARKER = '<!-- rigour:summary -->';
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

const RECEIPT_LISTED = 5;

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
    const api = new GitHub(target, fetchImpl);
    const ours = (c: any) => c?.user?.login === (target.botLogin || DEFAULT_BOT_LOGIN);
    const threads = ownThreads(await api.list(`/pulls/${target.pr}/comments`), ours);
    // One answered as gone is not "posted": the finding came back, and gets a comment of its own.
    const live = threads.filter(thread => !answered(thread));
    const posted = new Set(live.map(thread => thread.key));
    const ranked = lineFindings(report);
    // A finding commented on before its key left out the line carries that key too: it is not commented on twice. A
    // judge words the same finding anew on each push, so its comments are matched by place and words.
    const fresh = ranked.filter(f => !posted.has(findingKey(f)) && !(f.legacy_key && posted.has(f.legacy_key)) && !live.some(thread => reportedAgain(thread, f)));
    const inlinePosted = await postInline(api, target, fresh.slice(0, Math.max(0, maxComments)));
    const { fixed, closed } = await closeFixed(api, target, live, report);
    const summary = withoutMentions(summaryBody(report, ranked.length, inlinePosted, ranked.length - fresh.length) + revisionLinks(report, target.repo));
    const existing = (await api.list(`/issues/${target.pr}/comments`)).find(c => ours(c) && typeof c.body === 'string' && c.body.includes(SUMMARY_MARKER));
    const summaryUpdated = existing
        ? await api.send('PATCH', `/issues/comments/${existing.id}`, { body: summary })
        : await api.send('POST', `/issues/${target.pr}/comments`, { body: summary });
    return { inline: inlinePosted, skippedAlreadyPosted: ranked.length - fresh.length, summaryUpdated, summary, fixed, closed };
}

/**
 * The comments as one review, so they notify once. GitHub refuses the whole review when one line is outside the diff
 * (a finding inside a changed function can be): then each goes alone, and only that one is lost to the summary.
 */
async function postInline(api: GitHub, target: PostTarget, findings: ReportFinding[]): Promise<number> {
    if (!findings.length) return 0;
    const comments = findings.map(f => ({ path: f.file, line: f.anchor_line ?? f.line, side: 'RIGHT', body: commentBody(f) }));
    if (await api.send('POST', `/pulls/${target.pr}/reviews`, { commit_id: target.sha, event: 'COMMENT', comments })) return comments.length;
    if (comments.length === 1) return 0;
    let posted = 0;
    for (const comment of comments) if (await api.send('POST', `/pulls/${target.pr}/comments`, { commit_id: target.sha, ...comment })) posted++;
    return posted;
}

/** An inline comment: the whole body notifies nobody it names (review-post-mentions.ts). */
export function commentBody(f: ReportFinding): string {
    const anchored = f.anchor_line !== undefined && f.line !== null && f.anchor_line !== f.line ? ` (root cause at line ${f.line})` : '';
    return withoutMentions([
        `**${f.severity.toUpperCase()}** · ${f.gate}${anchored}`,
        '',
        // Never a marker of its own: a model's words may hold one.
        f.message.replaceAll('<!--', '&lt;!--'),
        ...(f.suggestion ? ['', `**Fix:** ${f.suggestion}`] : []),
        '',
        ...(f.dismissable === false ? [] : [`<sub>Not a bug? \`rigour dismiss ${findingKey(f)} --reason "…"\` and commit \`${sourceOf(f) === 'reviewer' ? '.rigour/dismissed-review-items.json' : '.rigour/dismissed.json'}\`: it never comes back.</sub>`]),
        '<sub>Or reply `/rigour not a bug because …`: `rigour learn-reviews` keeps your reason for the team to approve.</sub>',
        SOURCE_MARKER(f),
        FINDING_MARKER(findingKey(f)),
    ].join('\n'));
}

/** The summary comment: file names, lessons and review items in it come from the pull request, so it notifies nobody either. */
export function summaryBody(report: ReviewReport, total: number, inline: number, alreadyPosted: number): string {
    const deep = report.deep;
    const lines = [
        SUMMARY_MARKER,
        `### Rigour review: ${report.status}`,
        '',
        total === 0 ? 'No findings on the lines this PR changes.' : findingsLine(total, inline, alreadyPosted, report.check_run),
    ];
    const tests = testChangeLines(report.test_changes);
    if (tests.length) lines.push('', '**Test changes (advisory)**', '', ...tests.map(line => '    ' + line));
    if (report.readiness) lines.push('', ...readinessMarkdown(report.readiness));
    if (report.context_findings?.length) lines.push('', `${report.context_findings.length} note(s) elsewhere in changed files (not blocking).`);
    if (report.receipt && report.receipt.functions > 0) lines.push('', ...receiptLines(report.receipt));
    if (report.reviewer?.record) lines.push('', ...recordLines(report.reviewer.record));
    if (report.dismissed) lines.push('', `${report.dismissed} finding(s) on changed lines were dismissed as not a bug (.rigour/dismissed.json).`);
    if (report.control_files_changed?.length) {
        lines.push('', `⚠️ This PR edits Rigour's own settings: ${report.control_files_changed.map(f => `\`${f}\``).join(', ')}. Review them like code.`);
    }
    if (deep?.router) {
        lines.push('', `Model review: ${deep.router.routed} of ${deep.router.functions} changed function(s) by risk`
            + `${deep.router.already_reviewed ? `; ${deep.router.already_reviewed} already reviewed before the PR` : ''}.`);
    }
    if (deep?.model) lines.push(`Model: \`${deep.model}\`${typeof deep.cost_usd === 'number' ? ` · cost $${deep.cost_usd.toFixed(3)}` : ''}.`);
    return withoutMentions(lines.join('\n'));
}

function findingsLine(total: number, inline: number, alreadyPosted: number, run: ReviewReport['check_run']): string {
    if (!run) return `${total} finding(s) on changed lines; ${inline} posted inline now${alreadyPosted ? `, ${alreadyPosted} posted on an earlier push` : ''}. The rest are in the job summary.`;
    if (run.error) return `${total} finding(s) on changed lines. The check run did not post (${run.error}).`;
    const rest = total - run.annotated;
    return `${total} finding(s) on changed lines, annotated on the check run **${run.name}**${rest > 0 ? ` (${run.annotated} annotated; ${rest} more not annotated)` : ''}.`;
}

/** Link to immutable revisions only for a clean checkout. A deleted test has only a base location. */
function revisionLinks(report: ReviewReport, repo: string): string {
    const revisions = report.test_changes?.revisions;
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !revisions) return '';
    const links: string[] = [];
    for (const [i, change] of (report.test_changes?.changes ?? []).slice(0, 12).entries()) {
        for (const side of ['before', 'after'] as const) {
            const location = change[side];
            const sha = side === 'before' ? revisions.base : revisions.head;
            if (!location || !sha || !/^[a-f0-9]{40,64}$/.test(sha)) continue;
            const file = location.file.split('/').map(part => encodeURIComponent(part).replace(/[()]/g, c => c === '(' ? '%28' : '%29')).join('/');
            links.push('[' + (i + 1) + ' ' + side + '](/' + repo + '/blob/' + sha + '/' + file + '#L' + location.line + ')');
        }
    }
    return links.length ? '\n\nTest evidence · ' + links.join(' · ') : '';
}

/** What was known about the changed functions before any model looked: reviewed, changed since, low risk, not covered. */
export function receiptLines(r: ReportReceipt): string[] {
    const counts = [
        `${r.functions} changed function${r.functions === 1 ? '' : 's'}`,
        `${r.reviewed} reviewed before this PR`,
        ...(r.changed_since_review ? [`${r.changed_since_review} changed after review`] : []),
        `${r.low_risk} low risk`,
        `**${r.not_covered.length} not covered**`,
    ];
    const lines = [`**Quality receipt:** ${counts.join(' · ')}`];
    if (r.set_aside) lines.push(`${r.set_aside} review(s) recorded by agents were not counted: this check is independent.`);
    for (const gap of r.not_covered.slice(0, RECEIPT_LISTED)) {
        const why = gap.lesson ? `matches a team lesson: ${gap.lesson}` : gap.changed_since_review ? 'changed after its review' : 'risky, not reviewed';
        lines.push(`- \`${gap.function}\` in \`${gap.file}:${gap.line}\`: ${why}`);
    }
    if (r.not_covered.length > RECEIPT_LISTED) lines.push(`- …and ${r.not_covered.length - RECEIPT_LISTED} more in the job summary.`);
    return lines;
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
    if (options.closeThreads) {
        const target = targetFromEnv();
        const closed = await closeAnswered(new GitHub(target, fetch as unknown as Fetch), target, c => c?.user?.login === target.botLogin);
        console.log(`Closed ${closed} conversation(s) whose finding is gone.`);
        return;
    }
    if (!options.report) throw new Error('review-post needs --report <path>, or --close-threads.');
    if (options.as !== undefined && options.as !== 'comments' && options.as !== 'check-run') throw new Error(`--as is comments or check-run, not "${options.as}"`);
    const report = JSON.parse(fs.readFileSync(options.report, 'utf8')) as ReviewReport & { error?: unknown };
    // `rigour review --json` that could not start writes {"error": ...} and no verdict: say why, post nothing.
    if (!report.status) throw new Error(`The review did not run, so there is nothing to post: ${String(report.error ?? 'the report has no status')}`);
    const target = targetFromEnv();
    // Loaded on demand: the check run module builds on this one.
    const run = options.as === 'check-run' ? await (await import('./review-check-run.js')).postCheckRun(report, target, fetch as unknown as Fetch, { blocking: options.blocking }) : undefined;
    if (run?.error) console.error(`Check run: ${run.error}`);
    const result = await postReview(run ? { ...report, check_run: run } : report, target, run ? 0 : Number(options.maxComments ?? 2));
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, result.summary.replace(SUMMARY_MARKER, '') + '\n');
    const where = run ? `check run ${run.error ? 'with an error' : run.created ? 'created' : 'updated'} (${run.annotated} annotation(s))` : `${result.inline} inline comment(s)`;
    console.log(`Posted ${where}; summary ${result.summaryUpdated ? 'updated' : 'not updated'}.`);
    if (result.fixed) console.log(`${result.fixed} earlier comment(s) answered: their finding is gone; ${result.closed} conversation(s) closed.${result.closed ? '' : ' Closing one needs `contents: write`: rigour setup --github --close-threads (docs/CI.md).'}`);
}
