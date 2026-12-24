/**
 * `rigour learn-reviews`: turn a repository's review points into lessons, on evidence. Reads GitHub
 * (merged PRs, their review comments and review bodies) and the local clone; writes only
 * .rigour/review-lessons.json (and, with rules, the audit log beside it).
 *
 * Every point is a candidate, whoever wrote it: a person, an AI posting under a person's login, a
 * review bot. Who wrote it, and whether the pull request changed those lines, are recorded and never
 * decide anything: agents apply review comments on their own, and people paste AI text. A person
 * decides (lessons.ts lessonState), shown what later happened to the lines (outcomes.ts) and whether
 * the same point was raised again on pull requests by different authors. The pull
 * request's author commenting on their own pull request is not a review point.
 *
 * Who may raise a point at all is not open, though: anyone can comment on a public repository's pull requests, so a
 * point counts only from someone with a role on the repository (owner, member, collaborator), a GitHub App the
 * repository installed, or a bot the team trusts; and on a merged pull request only one posted, and not edited,
 * before it merged (reviewsCount).
 */
import { changedSince, gitIn, withActedOn, type Git, type MergedPr, type ReviewBody, type ReviewComment } from './acted-on.js';
import { outcomeFor, revertOf } from './outcomes.js';
import fs from 'fs';
import path from 'path';
import type { NotRequestReason } from './requests.js';
import { carryDecisions } from './counted-lessons.js';
import { inTheirWords, lessonFromComment, lessonsFromReview, lessonsPath, lessonState, mergeLessons, raisedAgain, readStoredLessons, writeLessons, type ReviewLesson } from './lessons.js';
import { mayWrite, readReplies, recordReplies, type PrReplies, type RepliesLearned } from './review-replies.js';
import { readTeamDecisionCache } from './team-decisions.js';
import { rulesFromReviews, type RuleWriter } from './rules-from-reviews.js';
import { githubApiOfflineRefusal } from '../utils/github-offline.js';
import { sharedStateDir } from '../utils/local-state.js';

type Fetch = (url: string, init?: any) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

export interface LearnFromReviewsOptions {
    token: string;
    /** Who the token reads as, for an error message (githubReader): an account, or where the token came from. Never the token. */
    readAs?: string;
    /** owner/name */
    repo: string;
    /** Only PRs merged on or after this ISO date. */
    since?: string;
    /** Only PRs merged before this ISO date (a time split for measuring); with `pr`, only reviews posted before it. */
    until?: string;
    /**
     * Learn from this one pull request, open or merged: its reviews up to `until`, acted on when files
     * changed after a review by its head as of `until`. A long-running pull request teaches as it goes.
     */
    pr?: number;
    limit?: number;
    /** The main branch, for outcome evidence (what later happened to the lines); none is gathered without it. */
    mainRef?: string;
    /** How long a point's unchanged lines must ship before that counts against it. */
    windowDays?: number;
    /** Rewrite each newly promoted lesson as the rule behind it, or drop it as no rule (rules-from-reviews.ts); off: the words as they are. */
    writeRules?: RuleWriter;
    apiUrl?: string;
    fetch?: Fetch;
    git?: Git;
    /** The team's own review automation (review.trusted_bots): its points are evidence like a person's, never a promotion. */
    trustedBots?: TrustedBot[];
    /** The account Rigour posts its comments as: replies to them are read (review-replies.ts). None are without it. */
    botLogin?: string;
}

/** A review bot a team trusts: its login and, ideally, a marker its comments carry (anyone using the login may post). */
export interface TrustedBot { login: string; marker?: string }

export interface LearnFromReviewsResult {
    prs: number;
    comments: number;
    actedOn: number;
    /** Review bodies read (each point in one is a candidate). */
    reviewBodies: number;
    /** Candidate points read this run, by who wrote them; `trusted` of the bots' are from a bot the team trusts. */
    candidates: { person: number; bot: number; trusted: number };
    /** Points that ask for nothing (review tool status, a description of the change, praise, status reports), by why: skipped, not learned. */
    skipped: Partial<Record<NotRequestReason, number>>;
    /** Lessons now promoted, by the evidence that promoted them; anti-lessons; candidates held back by counter-evidence. */
    promoted: Record<'outcome' | 'correction' | 'person' | 'recurrence' | 'legacy', number>;
    rejected: number;
    heldBack: number;
    /** Candidates people raised on several pull requests: the ones most worth a person's decision. */
    raisedAgain: number;
    /** With writeRules: points rewritten as rules, and points the model called no rule (dropped). */
    rules?: number;
    notRules?: number;
    /** With botLogin: what people replied to Rigour's own comments, new this run. */
    replies?: RepliesLearned;
    added: number;
    verified: number;
    total: number;
}

export async function learnFromReviews(cwd: string, options: LearnFromReviewsOptions): Promise<LearnFromReviewsResult> {
    readableTime('--since', options.since);
    readableTime('--until', options.until);
    const git = options.git ?? gitIn(cwd);
    const github = githubReads(options);
    const { prs, replies: threads } = await readPrs(options, github);
    const lessons: ReviewLesson[] = [];
    let comments = 0;
    let acted = 0;
    let bodies = 0;
    const skipped: Partial<Record<NotRequestReason, number>> = {};
    const onSkip = (reason: NotRequestReason) => { skipped[reason] = (skipped[reason] ?? 0) + 1; };
    for (const pr of prs) {
        comments += pr.comments.length;
        for (const comment of withActedOn(git, pr)) {
            if (comment.actedOn) acted++;
            const lesson = lessonFromComment(git, comment, undefined, onSkip);
            if (lesson) lessons.push(lesson);
        }
        for (const review of pr.reviews) {
            bodies++;
            lessons.push(...lessonsFromReview(review, changedSince(git, review.commit, pr.mergeSha), undefined, onSkip));
        }
    }
    const known = new Set(readStoredLessons(cwd).flatMap(l => l.evidence.map(e => e.comment)));
    const points = lessons.flatMap(l => l.evidence).filter(e => e.kind === 'point' && !known.has(e.comment));
    // Comments read before go through too: each lands on its own lesson (mergeLessons matches the comment), which
    // takes the text this version derives from it. Nothing is added twice.
    const read = readStoredLessons(cwd);
    const merged = mergeLessons(read, lessons);
    // Outcomes accrue after the merge: every candidate whose pull request was read this run is checked again.
    if (options.mainRef) {
        const byNumber = new Map(prs.filter(pr => pr.mergedAt).map(pr => [pr.number, pr]));
        const reverts = new Map([...byNumber.values()].map(pr => [pr.number, revertOf(git, pr, { mainRef: options.mainRef!, until: options.until })]));
        for (const lesson of merged.lessons) {
            if (lesson.state !== 'candidate' || lesson.evidence.some(e => e.kind === 'outcome' || e.kind === 'lines' || e.kind === 'counter')) continue;
            for (const point of lesson.evidence.filter(e => (e.kind ?? 'point') === 'point')) {
                const pr = byNumber.get(point.pr);
                if (!pr) continue;
                const found = (point.actedOn === false ? reverts.get(pr.number) : undefined) ?? outcomeFor(git, lesson, pr, { mainRef: options.mainRef, until: options.until, windowDays: options.windowDays });
                if (found) {
                    // A fix on the point's lines, or a revert, is evidence for a person to promote in Studio, never a promotion (lessonState).
                    lesson.evidence.push(found.kind === 'outcome' ? { ...found, kind: 'lines' } : found);
                    break;
                }
            }
        }
        for (const lesson of merged.lessons) Object.assign(lesson, lessonState(lesson));
    }
    // Rules are written for what evidence promoted, once: the model is paid only for lessons that will be served.
    let written: Awaited<ReturnType<typeof rulesFromReviews>> | undefined;
    const unwritten = merged.lessons.filter(l => l.state === 'verified' && !l.evidence.some(e => e.said) && !inTheirWords(l));
    if (options.writeRules && unwritten.length) {
        written = await rulesFromReviews(unwritten, options.writeRules);
        auditRules(cwd, unwritten, written.lessons);
        carryDecisions(cwd, unwritten, written.lessons, lessonState);
        const replaced = new Set(unwritten.map(l => l.id));
        merged.lessons = [...merged.lessons.filter(l => !replaced.has(l.id)), ...written.lessons.map(l => ({ ...l, ...lessonState(l) }))];
    }
    // Outcomes and rule writing can take long (git, a model call): a decision made meanwhile is kept, not overwritten.
    writeLessons(cwd, merged.lessons, read);
    // Replies go to the store in a step of their own: matching a review point to a lesson by its names must never touch them.
    const replies = options.botLogin ? await recordReplies(cwd, threads, { mayApprove: approvers(github), teamDecides: !!readTeamDecisionCache(cwd) }) : undefined;
    if (replies) merged.lessons = readStoredLessons(cwd);
    const promoted = { outcome: 0, correction: 0, person: 0, recurrence: 0, legacy: 0 };
    for (const l of merged.lessons) if (l.state === 'verified' && l.promotedBy) promoted[l.promotedBy]++;
    return {
        prs: prs.length, comments, actedOn: acted, reviewBodies: bodies,
        candidates: { person: points.filter(e => e.source !== 'bot').length, bot: points.filter(e => e.source === 'bot').length, trusted: points.filter(e => e.source === 'bot' && e.trusted).length },
        skipped,
        promoted, rejected: merged.lessons.filter(l => l.state === 'rejected').length,
        heldBack: merged.lessons.filter(l => l.state === 'candidate' && l.evidence.some(e => e.kind === 'counter')).length,
        raisedAgain: merged.lessons.filter(raisedAgain).length,
        ...(replies ? { replies } : {}),
        ...(written ? { rules: written.rules, notRules: written.dropped } : {}),
        added: merged.added, verified: merged.lessons.filter(l => l.state === 'verified').length, total: merged.lessons.length,
    };
}

/**
 * Why a GitHub read failed. A 401 is a token GitHub refused. With several accounts, 403 and 404 most often mean this account cannot see the
 * repository, not that it is the wrong one: say which account read it, and how to name another. Never the token.
 */
function cannotRead(options: LearnFromReviewsOptions, status: number, path: string): string {
    // 401 is the credentials themselves, whatever the repository: say that plainly, not "may not have access".
    if (status === 401) return `GitHub refused the credentials of ${options.readAs ?? 'this token'} (HTTP 401: the token is wrong, expired or revoked), so ${options.repo} could not be read: sign in again with \`gh auth login\`, or set a valid GH_TOKEN or GITHUB_TOKEN. Asked for ${path}.`;
    if (status !== 403 && status !== 404) return `GitHub ${path}: HTTP ${status}`;
    return `can't read ${options.repo} as ${options.readAs ?? 'this token'} (HTTP ${status}): the account may not have access; name another with review.github_account / RIGOUR_GITHUB_ACCOUNT, or check gh auth status. Asked for ${path}.`;
}

type Get = (url: string) => Promise<any>;

/** GitHub's API for this repository: each read throws in a person's words, except `ask`, which answers with the status. */
interface GitHubReads { base: string; get: Get; ask(url: string): Promise<{ ok: boolean; status: number; json(): Promise<any> }> }

function githubReads(options: LearnFromReviewsOptions): GitHubReads {
    // Offline, judged by the host this call reaches: GITHUB_API_URL's, else api.github.com (utils/github-offline.ts).
    const refused = githubApiOfflineRefusal(options.apiUrl);
    if (refused) throw new Error(refused);
    const fetchImpl = options.fetch ?? (fetch as unknown as Fetch);
    const base = `${(options.apiUrl || 'https://api.github.com').replace(/\/$/, '')}/repos/${options.repo}`;
    const ask = (url: string) => fetchImpl(url, { headers: { Authorization: `Bearer ${options.token}`, Accept: 'application/vnd.github+json' } });
    const get = async (url: string) => {
        const response = await ask(url);
        if (!response.ok) throw new Error(cannotRead(options, response.status, url.replace(base, '')));
        return response.json();
    };
    return { base, get, ask };
}

/**
 * Whether a person may approve a reply: GitHub's own word that they have write access or more to this repository, asked
 * once per person. Undefined when GitHub does not say (the token may not ask): no approval then, and it is counted.
 */
function approvers({ base, ask }: GitHubReads): (login: string) => Promise<boolean | undefined> {
    const answers = new Map<string, boolean | undefined>();
    return async login => {
        if (!answers.has(login)) {
            let answer: boolean | undefined;
            try {
                const response = await ask(`${base}/collaborators/${encodeURIComponent(login)}/permission`);
                answer = response.ok ? mayWrite(await response.json()) : response.status === 404 ? false : undefined;
            } catch {
                answer = undefined; // no answer is no approval; learning goes on
            }
            answers.set(login, answer);
        }
        return answers.get(login);
    };
}

/** The pull requests to learn from, and the replies to Rigour's comments on each. */
async function readPrs(options: LearnFromReviewsOptions, { base, get }: GitHubReads): Promise<{ prs: MergedPr[]; replies: PrReplies[] }> {
    const found: { prs: MergedPr[]; replies: PrReplies[] } = { prs: [], replies: [] };
    const add = (pr: Omit<MergedPr, 'comments' | 'reviews'>, login: unknown, comments: any[], reviews: any[]) => {
        const author = String(login ?? '');
        const counts = reviewsCount(author, pr.mergedAt, options);
        found.prs.push({
            ...pr,
            comments: comments.filter(c => counts(c, c.created_at, c.updated_at)).flatMap(c => toComment(pr.number, c, author, options)),
            reviews: reviews.filter(r => counts(r, r.submitted_at) && r.commit_id && String(r.body ?? '').trim()).map(r => toReview(pr.number, r, author, options)),
        });
        if (options.botLogin) found.replies.push(readReplies({ number: pr.number, author }, comments, reviews, { botLogin: options.botLogin, until: options.until }));
    };
    if (options.pr !== undefined) {
        const { pr, head, comments, reviews } = await onePr(options, base, get);
        add({ number: Number(options.pr), mergeSha: head, mergedAt: pr.merged_at ?? '' }, pr.user?.login, comments, reviews);
        return found;
    }
    const limit = options.limit ?? 100;
    for (let page = 1; found.prs.length < limit && page <= 20; page++) {
        const batch: any[] = await get(`${base}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`);
        if (batch.length === 0) break;
        for (const pr of batch) {
            if (!pr.merged_at || !pr.merge_commit_sha) continue;
            if (options.since && postedBefore(options.since, pr.merged_at)) continue;
            if (!postedBefore(options.until, pr.merged_at)) continue;
            const raw = await listed(get, `${base}/pulls/${pr.number}/comments?per_page=100`);
            const reviews = await listed(get, `${base}/pulls/${pr.number}/reviews?per_page=100`);
            add({ number: pr.number, mergeSha: pr.merge_commit_sha, mergedAt: pr.merged_at }, pr.user?.login, raw, reviews);
            if (found.prs.length >= limit) break;
        }
    }
    return found;
}

/** A pull request's whole list: replies come last, and one missing from it is read as deleted. */
async function listed(get: Get, url: string): Promise<any[]> {
    const items: any[] = await get(url);
    for (let page = 2; page <= 30 && items.length === (page - 1) * 100; page++) items.push(...await get(`${url}&page=${page}`));
    return items;
}

/** One pull request: its head as of `until`, and its review comments and reviews, all of them. */
async function onePr(options: LearnFromReviewsOptions, base: string, get: Get): Promise<{ pr: any; head: string; comments: any[]; reviews: any[] }> {
    const pr = await get(`${base}/pulls/${options.pr}`);
    // Every page: a long-running pull request has hundreds of commits and comments.
    const all = async (url: string) => {
        const items: any[] = [];
        for (let page = 1; page <= 30; page++) {
            const batch: any[] = await get(`${url}?per_page=100&page=${page}`);
            items.push(...batch);
            if (batch.length < 100) break;
        }
        return items;
    };
    const commits = await all(`${base}/pulls/${options.pr}/commits`);
    const atUntil = commits.filter(c => postedBefore(options.until, c.commit?.committer?.date)).at(-1)?.sha;
    const comments = await all(`${base}/pulls/${options.pr}/comments`);
    const reviews = await all(`${base}/pulls/${options.pr}/reviews`);
    return { pr, head: atUntil ?? pr.head?.sha, comments, reviews };
}

/** Roles that may review a repository's pull requests; anyone else can comment on a public repository's. */
const REVIEWER_ROLES = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

/**
 * Whether a review comment or review on a pull request counts as a point: not its author's own; by someone with a
 * role on the repository, a GitHub App (only one the repository installed can post), or a bot the team trusts; posted
 * before `until`; and on a merged pull request, posted before the merge and, for a review comment, not edited after
 * it. A review body has no edit time in GitHub's API: one edited after the merge still counts, as posted. An open pull
 * request (`--pr`) has no merge to cut at. An App's points are counted but never verify or serve a lesson on their own
 * (lessons.ts raisedOnlyByBots, raisedByNoPerson).
 */
function reviewsCount(prAuthor: string, mergedAt: unknown, options: LearnFromReviewsOptions): (item: any, posted: unknown, edited?: unknown) => boolean {
    const merged = typeof mergedAt === 'string' && mergedAt ? Date.parse(mergedAt) : undefined;
    const atOrBefore = (at: unknown) => typeof at === 'string' && Date.parse(at) <= merged!;
    return (item, posted, edited) => {
        const login = item?.user?.login;
        if (!login || login === prAuthor || !postedBefore(options.until, posted)) return false;
        const role = REVIEWER_ROLES.has(String(item.author_association)) || item.user.type === 'Bot' || !!who(item.user, String(item.body ?? ''), options.trustedBots).trusted;
        if (!role) return false;
        if (merged === undefined) return true;
        return typeof posted === 'string' && Date.parse(posted) < merged && (edited === undefined || atOrBefore(edited));
    };
}

/** A time cutoff that is not a date or a time is refused, not compared. */
function readableTime(flag: string, value: string | undefined): void {
    if (value !== undefined && Number.isNaN(Date.parse(value))) throw new Error(`${flag} "${value}" is not a date or a time (use ISO 8601, e.g. 2026-09-25 or 2026-09-25T10:00:00Z)`);
}

/**
 * Posted before `until` (when one is given): what a store as of `until` could have read. Compared as instants, not
 * strings, so an offset (`+05:30`) or a bare date in `until` reads right against GitHub's UTC times.
 */
function postedBefore(until: string | undefined, at: unknown): boolean {
    return !until || (typeof at === 'string' && Date.parse(at) < Date.parse(until));
}

/** A review body as learning reads it: who wrote it, and whether that is a bot the team trusts. */
function toReview(prNumber: number, r: any, prAuthor: string, options: LearnFromReviewsOptions): ReviewBody {
    const body = String(r.body);
    return { id: String(r.id), prNumber, commit: r.commit_id, body, author: String(r.user.login), ...who(r.user, body, options.trustedBots), prAuthor, ...(r.submitted_at ? { postedAt: String(r.submitted_at) } : {}) };
}

/** A review comment where it was written; marked when edited at or after `until`, since only its edited text is served. */
function toComment(prNumber: number, c: any, prAuthor: string, options: LearnFromReviewsOptions): ReviewComment[] {
    const until = options.until;
    const end = c.original_line ?? c.line;
    const commit = c.original_commit_id ?? c.commit_id;
    if (!c.path || !end || !commit || c.in_reply_to_id) return [];
    const start = c.original_start_line ?? c.start_line ?? end;
    const edited = !!until && typeof c.updated_at === 'string' && !postedBefore(until, c.updated_at);
    const body = String(c.body ?? '');
    return [{ id: String(c.id), prNumber, path: c.path, start: Math.min(start, end), end, commit, body, author: String(c.user?.login ?? ''), ...who(c.user, body, options.trustedBots), prAuthor, ...(edited ? { editedAfterUntil: true as const } : {}), ...(c.created_at ? { postedAt: String(c.created_at) } : {}) }];
}

/**
 * Who wrote a point: a person or a bot, and, for a bot, whether the team trusts it: its login is on the team's list
 * and, when the entry names a marker, the comment carries it. Only a bot is ever trusted: a person's login needs no trust.
 */
function who(user: any, body: string, trusted: TrustedBot[] = []): { source: 'person' | 'bot'; trusted?: true } {
    const source = sourceOf(user);
    const login = String(user?.login ?? '').toLowerCase();
    const ok = source === 'bot' && trusted.some(t => t.login.toLowerCase() === login && (!t.marker || body.includes(t.marker)));
    return ok ? { source, trusted: true } : { source };
}

/** A GitHub App or a bot account (`type: Bot`, or a login like `name[bot]`), else a person's login, whose text may itself be an AI's. */
function sourceOf(user: any): 'person' | 'bot' {
    return user?.type === 'Bot' || /\[bot\]$|bot$/i.test(String(user?.login ?? '')) ? 'bot' : 'person';
}

/** Every point the model judged, with the person's words and what it made of them (a rule, or none), beside the lessons for audit. */
function auditRules(cwd: string, points: ReviewLesson[], kept: ReviewLesson[]): void {
    const at = new Date().toISOString();
    const byComment = new Map(kept.flatMap(l => l.evidence.map(e => [e.comment, l] as const)));
    const lines = points.map(p => {
        const e = p.evidence[0];
        const rule = byComment.get(e.comment);
        return JSON.stringify({ at, pr: e.pr, author: e.author, said: p.text, rule: rule && rule.text !== p.text ? rule.text : rule ? '(kept as said)' : null });
    });
    const file = path.join(path.dirname(lessonsPath(cwd)), 'review-rules-log.jsonl');
    if (path.basename(path.dirname(file)) === '.rigour') sharedStateDir(path.dirname(path.dirname(file)));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${lines.join('\n')}\n`);
}
