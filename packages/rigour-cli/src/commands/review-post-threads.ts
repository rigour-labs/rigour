/**
 * Rigour's own comment threads after the push that fixed them. A thread that stays open says there is still something
 * to do, so one whose finding is gone gets a one-line answer, and is closed where the token may close it.
 *
 * Gone is shown, never assumed: the review finished, what found the finding ran again and does not report it, and for
 * the reviewer, whose judges are not the same twice, the code under the comment changed too. The single model pass
 * looks only at the functions it judges risky, so its silence proves nothing and its threads stay open. So does one
 * posted before comments said what found them.
 *
 * Only Rigour's own threads are touched. One a person wrote in is answered and left for them to close, and one a person
 * closed or opened again stays as they left it. The answer is a reply, not an edit: `rigour learn-reviews` trusts a
 * comment only as it was posted.
 */
import { textSimilarity } from '@rigour-labs/core';
import type { Forge } from './review-post-forge.js';
import type { ReportFinding, ReviewReport } from './review-post.js';
import { reviewerFindings, sourceOf, type FindingSource, type ReportItem } from './review-post-reviewer.js';

/** What found it, and for a check which one: a thread is closed only when that ran again. */
export const SOURCE_MARKER = (f: ReportFinding) => `<!-- rigour:source:${sourceOf(f)}${sourceOf(f) === 'check' && f.checks?.length ? `:${f.checks.join(',')}` : ''} -->`;
/** The end of a comment as commentBody writes it. Only the end counts: what is above it holds a model's words. */
const MARKERS = /(?:<!-- rigour:source:(check|reviewer|model)(?::([\w,.-]+))? -->\s*)?<!-- rigour:finding:([0-9a-f]+) -->\s*$/;
/** The end of an answer. `open`: the token could not close the thread, so a job that may still should. */
const ANSWER = /<!-- rigour:fixed(:open)? -->\s*$/;

export interface OwnThread {
    id: number;
    key: string;
    source?: FindingSource;
    /** The checks it came from. */
    checks: string[];
    file: string;
    /** Where it sits now, or sat when it was posted. */
    line?: number;
    /** GitHub no longer finds the lines it was posted on in the pull request's diff. */
    outdated: boolean;
    /** The class and the words of the finding, for the reviewer's. */
    finding: ReportItem;
    /** A person wrote in it. */
    discussed: boolean;
    /** Rigour's answer that the finding is gone. */
    answer?: { id: number; open: boolean };
}

/** The threads Rigour started on this pull request, from its review comments. */
export function ownThreads(comments: any[], ours: (comment: any) => boolean): OwnThread[] {
    const replies = new Map<unknown, any[]>();
    for (const c of comments) if (c.in_reply_to_id) replies.set(c.in_reply_to_id, [...(replies.get(c.in_reply_to_id) ?? []), c]);
    return comments.filter(c => !c.in_reply_to_id && ours(c)).flatMap(c => {
        const body = String(c.body ?? '');
        const found = MARKERS.exec(body);
        if (!found) return [];
        const inThread = replies.get(c.id) ?? [];
        const answer = inThread.filter(ours).filter(r => ANSWER.test(String(r.body ?? ''))).at(-1);
        const line = c.line ?? c.original_line;
        return [{
            id: c.id, key: found[3], ...(found[1] ? { source: found[1] as FindingSource } : {}), checks: found[2]?.split(',') ?? [],
            file: String(c.path ?? ''), ...(line ? { line } : {}), outdated: c.line === null, finding: findingIn(body),
            discussed: inThread.some(r => !ours(r)),
            ...(answer ? { answer: { id: answer.id, open: !!ANSWER.exec(answer.body)![1] } } : {}),
        }];
    });
}

export function answered(thread: OwnThread): boolean {
    return !!thread.answer;
}

/** The class and the words of a posted finding: `**HIGH** · class (judges)`, then the message, then the fix or the footer. */
function findingIn(body: string): ReportItem {
    const [first] = body.split('\n', 1);
    const issue = body.slice(first.length).split(/\n\n(?:\*\*Fix:\*\* |<sub>)/)[0];
    return { id: '', kind: 'finding', class: classOf(first.replace(/^\*\*[A-Z]+\*\* · /, '')), issue: issue.trim() };
}

const classOf = (gate: string) => gate.replace(/ \([^)]*\)$/, '');

/** How many words two wordings of one finding share, and how few when they also name the same class and place. */
const SAME_WORDS = 0.4;
const SAME_PLACE_WORDS = 0.15;
const SAME_PLACE_LINES = 3;

/** Whether a thread of the reviewer's is about this finding, worded by a judge that did not see the comment. */
export function reportedAgain(thread: OwnThread, f: ReportFinding): boolean {
    return thread.source === 'reviewer' && sourceOf(f) === 'reviewer' && alike(thread, f.file, f.line ?? undefined, { id: '', kind: 'finding', class: classOf(f.gate), issue: f.message });
}

function alike(thread: OwnThread, file: string | undefined, line: number | undefined, item: ReportItem): boolean {
    if (file !== thread.file) return false;
    const words = textSimilarity({ ...item, consequence: undefined }, thread.finding);
    const samePlace = item.class === thread.finding.class && line !== undefined && thread.line !== undefined && Math.abs(line - thread.line) <= SAME_PLACE_LINES;
    return words >= SAME_WORDS || (samePlace && words >= SAME_PLACE_WORDS);
}

/** Whether this report shows the thread's finding is gone. */
function isGone(thread: OwnThread, report: ReviewReport): boolean {
    if (report.status !== 'PASS' && report.status !== 'FAIL') return false;
    if (thread.source === 'check') {
        // Shown to have run, each of them: one that is off now, was skipped or crashed reports nothing either.
        if (!thread.checks.length || !thread.checks.every(check => report.checks_run?.includes(check))) return false;
        const reported = [report.failures, report.file_findings, report.context_findings, report.advisory].flatMap(list => list ?? []);
        return !reported.some(f => f.key === thread.key || f.legacy_key === thread.key);
    }
    if (thread.source !== 'reviewer' || !thread.outdated) return false;
    const reviewer = report.reviewer;
    if (reviewer?.outcome !== 'passed' && reviewer?.outcome !== 'findings') return false;
    if (reviewerFindings(report).some(f => reportedAgain(thread, f))) return false;
    // Said less surely this time is still said.
    const others = [reviewer.items, reviewer.disputed, reviewer.unverified, reviewer.notes, reviewer.advisory].flatMap(list => list ?? []);
    return !others.some(item => item.id === thread.key || [{ file: item.file, line: item.line }, ...(item.locations ?? [])]
        .some(at => alike(thread, at.file, at.line, { ...item, issue: `${item.issue} ${item.consequence ?? ''}` })));
}

/** Answers each thread whose finding is gone, and closes those no person wrote in where the token may. */
export async function closeFixed(forge: Forge, threads: OwnThread[], report: ReviewReport): Promise<{ fixed: number; closed: number }> {
    const gone = threads.filter(thread => isGone(thread, report));
    if (!gone.length) return { fixed: 0, closed: 0 };
    const known = await forge.conversations();
    let fixed = 0;
    let closed = 0;
    for (const thread of gone) {
        const conversation = known.get(thread.id);
        if (conversation?.resolved) continue; // a person closed it: nothing left to say
        const done = !thread.discussed && !!conversation && await forge.close(conversation.id);
        const left = !thread.discussed && !done;
        if (await forge.answer(thread.id, answerBody(thread, forge.sha, left))) fixed++;
        if (done) closed++;
    }
    return { fixed, closed };
}

function answerBody(thread: OwnThread, sha: string, open: boolean): string {
    const at = `\`${sha.slice(0, 7)}\``;
    const why = thread.source === 'reviewer' ? `The code here changed, and the review of ${at} no longer reports this.` : `No longer reported as of ${at}.`;
    return `${why}\n<!-- rigour:fixed${open ? ':open' : ''} -->`;
}

/**
 * Closes the threads an earlier job answered and could not close. For a job of its own with `contents: write`, which
 * GitHub asks for to close a conversation: it reads only GitHub, never the pull request's code or the report.
 */
export async function closeAnswered(forge: Forge): Promise<number> {
    const waiting = ownThreads(await forge.comments(), forge.ours).filter(thread => thread.answer?.open && !thread.discussed);
    if (!waiting.length) return 0;
    const known = await forge.conversations();
    let closed = 0;
    for (const thread of waiting) {
        const conversation = known.get(thread.id);
        if (!conversation) continue;
        if (!conversation.resolved && !await forge.close(conversation.id)) throw new Error('GitHub refused to close a conversation: this job needs `contents: write` and `pull-requests: write`.');
        if (!conversation.resolved) closed++;
        // Closed once: a person who opens it again keeps it open.
        await forge.edit(thread.answer!.id, answerBody(thread, forge.sha, false));
    }
    return closed;
}
