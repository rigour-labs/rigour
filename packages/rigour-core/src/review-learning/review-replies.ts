/**
 * What people reply to Rigour's own inline comments on a pull request, read after the fact by `rigour learn-reviews`.
 *
 * Two replies mean something, both explicit commands at the very start of the reply:
 *
 *   /rigour not a bug because <reason>    the finding is overruled, in the person's words: a candidate, never more
 *   /rigour approve                       someone with write access confirms that reply: only now a decision
 *
 * Anything else (a thank-you, a question, a command without a reason) teaches nothing. Nobody guesses at prose.
 *
 * Anyone can comment on a public repository, so a comment's text decides nothing but what it says. Who may overrule is
 * GitHub's author_association; who may approve is GitHub's permission API for that person on that repository, never the
 * pull request's own author (an agent often posts under their login). A bot's comment, and one edited after it was
 * posted, does neither: someone else with write access may have edited it. A reply edited or deleted after it was read
 * is withdrawn at the next read, its words dropped. The words are kept as quoted data: markup and invisible characters
 * removed, bounded in length.
 *
 * In a repository shared through a team database only an sme or owner decides, so an approval there is evidence for
 * them (`held`). A finding of a check compiled from a lesson is about that lesson: replies are recorded on it and flag
 * it for a person (lessons.ts pendingDecision), and never change its state.
 */
import crypto from 'crypto';
import { recordThreadApprovals } from './counted-lessons.js';
import { holdsDecision, lessonState, lessonSymbols, readStoredLessons, REPLY_KINDS, storedOrAdopted, updateLessons, withoutBlocks, type LessonEvidence, type ReviewLesson } from './lessons.js';
import { withoutEmphasis } from './review-points.js';

/** The hidden marker Rigour's comment ends with (review-post.ts). Only the last line counts: a finding's message may quote one. */
const MARKER = /<!-- rigour:finding:([0-9a-f]{8,64}) -->\s*$/;
/** How a compiled check names its lesson, at the end of its message (compiled-lessons.ts). */
const FROM_LESSON = /\(compiled from lesson ([0-9a-f]{12});[^)]*\)\s*$/;
const OVERRULES = /^\/rigour\s+(?:not\s+an?\s+(?:bug|problem|issue)|not\s+wanted|wrong)\b(?:\s+here\b)?\s*,?\s*(?:because\b|:)([\s\S]*)$/i;
const APPROVES = /^\/rigour\s+approve[.!]?$/i;
/** As much of a comment as is read, and as much of a reason and a finding as is kept. */
const MAX_READ = 2000;
const MAX_REASON = 300;
const MAX_FINDING = 220;
/** A reason says something: this many words at least. */
const MIN_REASON_WORDS = 2;
/** GitHub stamps `updated_at` up to a second or so after `created_at` on a comment nobody edited. */
const EDIT_GRACE_MS = 5000;
/** Roles on the repository, as GitHub states them: who may overrule a finding, the pull request's author included. */
const ROLES = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const MAY_WRITE = new Set(['admin', 'maintain', 'write']);

interface Finding {
    key: string;
    text: string;
    symbols: string[];
    file: string;
    /** Rigour's comment, and who posted it. */
    comment: string;
    author: string;
    /** The lesson the finding was compiled from. */
    lesson?: string;
}

interface FindingReply {
    pr: number;
    prAuthor: string;
    /** `reply-<comment id>`: a reply read twice is one piece of evidence. */
    comment: string;
    author: string;
    at: string;
    finding: Finding;
    reason: string;
    /** An approval: the overruling reply it confirms. */
    approves?: string;
}

/** One pull request's replies, and every comment on it that is there and unedited. */
export interface PrReplies { pr: number; replies: FindingReply[]; standing: Set<string> }

/** What this run took from replies: new ones only. */
export interface RepliesLearned {
    overruled: number;
    /** Approvals that decided a finding, and approvals recorded for a person to decide (a team database, or a lesson's check). */
    approved: number;
    held: number;
    /** Approvals not counted because GitHub did not say what access the person has. */
    unchecked: number;
    withdrawn: number;
}

/** What GitHub says of a person's access: write or more, less, or no answer. */
export type MayApprove = (login: string) => Promise<boolean | undefined>;

/** Whether a permission API answer is write access or higher. */
export function mayWrite(answer: any): boolean {
    return MAY_WRITE.has(String(answer?.permission));
}

/** Untrusted text as it is kept and shown: one line, no markup, no control or invisible characters, at most `max` characters. */
function quoted(text: string, max: number): string {
    const bare = withoutBlocks(text).replace(/<!--[\s\S]*$/, '').replace(/^\s*>.*$/gm, '').replace(/<\/?[a-z][^>]*>/gi, '');
    const line = withoutEmphasis(bare).replace(/\p{Cc}/gu, ' ').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim();
    return [...line].slice(0, max).join('').trim();
}

/** The reason an overruling reply gives, or undefined for any other reply. Its first paragraph: a mail reply quotes the thread below it. */
function reasonOf(body: string): string | undefined {
    const said = OVERRULES.exec(body.slice(0, MAX_READ).replace(/\r\n?/g, '\n').trim())?.[1];
    if (!said) return undefined;
    const reason = said.split(/\n\s*\n/).map(p => quoted(p, MAX_REASON)).find(Boolean) ?? '';
    if (reason.endsWith('?') || reason.split(' ').filter(w => /[\p{L}\p{N}]/u.test(w)).length < MIN_REASON_WORDS) return undefined;
    return reason;
}

/** The finding Rigour's own comment is about, from the comment as review-post.ts writes it. */
function findingIn(comment: any): Finding | undefined {
    const body = String(comment.body ?? '');
    const key = MARKER.exec(body)?.[1];
    if (!key || !comment.path) return undefined;
    // The first line is the severity and the check; the fix and the footer follow the message.
    const message = body.slice(body.indexOf('\n') + 1).split(/\n\n(?:\*\*Fix:\*\* |<sub>)/)[0].trim();
    const text = quoted(message.slice(0, MAX_READ), MAX_FINDING);
    if (!text) return undefined;
    const lesson = FROM_LESSON.exec(message)?.[1];
    return { key, text, symbols: lessonSymbols(text, []), file: String(comment.path), comment: `finding-${comment.id}`, author: String(comment.user.login), ...(lesson ? { lesson } : {}) };
}

/** A person at a keyboard, as far as GitHub says: not a bot account, and not an app posting for someone. */
function isPerson(comment: any, botLogin: string): boolean {
    const login = String(comment.user?.login ?? '');
    return comment.user?.type === 'User' && !/\[bot\]$|bot$/i.test(login) && login !== botLogin && !comment.performed_via_github_app;
}

/**
 * The replies on one pull request that overrule or approve, from GitHub's review comments and reviews. `botLogin` is
 * the account Rigour posts as: anyone can write a hidden marker, so only that account's comments are Rigour's.
 */
export function readReplies(pr: { number: number; author: string }, comments: any[], reviews: any[], options: { botLogin: string; until?: string }): PrReplies {
    // A comment drafted in a pending review is stamped updated when the review is submitted: that is no edit.
    const submitted = new Map(reviews.map(r => [r.id, Date.parse(r.submitted_at) || 0]));
    const unedited = (c: any) => Date.parse(c.updated_at) <= Math.max(Date.parse(c.created_at), submitted.get(c.pull_request_review_id) ?? 0) + EDIT_GRACE_MS;
    const standing = comments.filter(unedited);
    const findings = new Map(standing.filter(c => !c.in_reply_to_id && c.user?.login === options.botLogin).map(c => [c.id, findingIn(c)]));
    const replies: FindingReply[] = [];
    const overruling = new Map<unknown, FindingReply>();
    const until = options.until ? Date.parse(options.until) : Infinity;
    const inOrder = standing.filter(c => c.in_reply_to_id && Date.parse(c.created_at) < until && isPerson(c, options.botLogin))
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id - b.id);
    for (const c of inOrder) {
        const finding = findings.get(c.in_reply_to_id);
        if (!finding) continue;
        const reply = { pr: pr.number, prAuthor: pr.author, comment: `reply-${c.id}`, author: String(c.user.login), at: String(c.created_at), finding };
        const reason = reasonOf(String(c.body ?? ''));
        const confirmed = overruling.get(c.in_reply_to_id);
        if (reason && ROLES.has(String(c.author_association))) {
            overruling.set(c.in_reply_to_id, { ...reply, reason });
            replies.push({ ...reply, reason });
        } else if (confirmed && APPROVES.test(String(c.body ?? '').trim()) && reply.author.toLowerCase() !== pr.author.toLowerCase()) {
            replies.push({ ...reply, reason: confirmed.reason, approves: confirmed.comment });
        }
    }
    return { pr: pr.number, replies, standing: new Set(standing.map(c => `reply-${c.id}`)) };
}

/**
 * Records the replies in the lessons store, each once, and withdraws those edited or deleted since they were read.
 * `teamDecides`: the repository is shared through a team database, so an approval is evidence for its sme or owner.
 */
export async function recordReplies(cwd: string, reads: PrReplies[], options: { mayApprove: MayApprove; teamDecides: boolean }): Promise<RepliesLearned> {
    const result: RepliesLearned = { overruled: 0, approved: 0, held: 0, unchecked: 0, withdrawn: 0 };
    const known = new Set(readStoredLessons(cwd).flatMap(l => l.evidence.filter(isReply).map(e => e.comment)));
    const fresh: FindingReply[] = [];
    // Asked before the store is locked, and only for an approval not recorded yet: one that counted is not undone when its author leaves.
    for (const reply of reads.flatMap(r => r.replies).filter(r => !known.has(r.comment))) {
        const allowed = reply.approves ? await options.mayApprove(reply.author) : true;
        if (allowed) fresh.push(reply);
        else if (allowed === undefined) result.unchecked++;
    }
    if (!fresh.length && !known.size) return result;
    const approved: Parameters<typeof recordThreadApprovals>[1] = [];
    updateLessons(cwd, lessons => {
        for (const reply of fresh) approved.push(...addReply(cwd, lessons, reply, options.teamDecides, result));
        for (const read of reads) result.withdrawn += withdraw(lessons, read);
    });
    recordThreadApprovals(cwd, approved);
    return result;
}

function isReply(e: LessonEvidence): boolean {
    return !!e.kind && REPLY_KINDS.has(e.kind);
}

/** Puts a reply on its lesson's trail. Returned when it is an approval: someone with write access decided, on GitHub. */
function addReply(cwd: string, lessons: ReviewLesson[], reply: FindingReply, teamDecides: boolean, result: RepliesLearned): Array<{ lesson: ReviewLesson; evidence: LessonEvidence }> {
    const lesson = lessonOf(cwd, lessons, reply);
    if (lesson.evidence.some(e => isReply(e) && e.comment === reply.comment)) return [];
    const held = teamDecides || !!reply.finding.lesson;
    const evidence: LessonEvidence = {
        kind: reply.approves ? 'reply-approved' : 'overruled', pr: reply.pr, comment: reply.comment, author: reply.author, source: 'person',
        prAuthor: reply.prAuthor, detail: reply.reason, postedAt: reply.at, at: reply.at,
        ...(reply.approves ? { replyTo: reply.approves, ...(held ? { held: true as const } : {}) } : {}),
    };
    // In its place in time: a decision a person made after this reply was posted still comes after it, and wins.
    const later = lesson.evidence.findIndex(e => holdsDecision(e) && Date.parse(e.at ?? '') > Date.parse(reply.at));
    lesson.evidence.splice(later === -1 ? lesson.evidence.length : later, 0, evidence);
    settle(lesson);
    if (!reply.approves) result.overruled++;
    else if (held) result.held++;
    else result.approved++;
    return reply.approves ? [{ lesson, evidence }] : [];
}

/**
 * The lesson a reply is about: the one its check was compiled from, also when this clone knows it only from its team,
 * else the finding's own candidate, made on its first reply.
 */
function lessonOf(cwd: string, lessons: ReviewLesson[], { finding, pr, prAuthor }: FindingReply): ReviewLesson {
    const compiledFrom = finding.lesson && storedOrAdopted(cwd, lessons, finding.lesson);
    if (compiledFrom) return compiledFrom;
    let lesson = lessons.find(l => l.finding === finding.key);
    if (!lesson) {
        const now = new Date().toISOString();
        const id = crypto.createHash('sha256').update(`finding\u0000${finding.key}`).digest('hex').slice(0, 12);
        lesson = { id, finding: finding.key, text: finding.text, file: finding.file, symbols: finding.symbols, state: 'candidate', evidence: [], createdAt: now, updatedAt: now };
        lessons.push(lesson);
    }
    // A bot's point: never served to an agent or a judge as something the team asked for unless a person promotes it.
    if (!lesson.evidence.some(e => e.comment === finding.comment)) {
        lesson.evidence.push({ kind: 'point', pr, prAuthor, comment: finding.comment, author: finding.author, source: 'bot', text: finding.text, at: lesson.createdAt });
    }
    return lesson;
}

/** A finding's candidate takes the state its evidence gives. Any other lesson keeps its own: replies only flag it. */
function settle(lesson: ReviewLesson): void {
    lesson.updatedAt = new Date().toISOString();
    if (!lesson.finding) return;
    const { state, promotedBy } = lessonState(lesson);
    lesson.state = state;
    if (promotedBy) lesson.promotedBy = promotedBy;
    else delete lesson.promotedBy;
}

/** Marks this pull request's recorded replies that were edited or deleted since, and the approvals of one. The words go; that there was a reply stays. */
function withdraw(lessons: ReviewLesson[], read: PrReplies): number {
    const gone = (comment: string | undefined) => !!comment && !read.standing.has(comment);
    let count = 0;
    for (const lesson of lessons) {
        const before = count;
        lesson.evidence = lesson.evidence.map(e => {
            if (!isReply(e) || e.pr !== read.pr || e.withdrawn || !(gone(e.comment) || gone(e.replyTo))) return e;
            count++;
            return { ...e, withdrawn: true as const, detail: 'withdrawn: the comment was edited or deleted' };
        });
        if (count > before) settle(lesson);
    }
    return count;
}

/** In a repository a team database decides for, approvals recorded before that was known wait for an sme or owner too. */
export function holdReplyApprovals(cwd: string): void {
    const counts = (e: LessonEvidence) => e.kind === 'reply-approved' && !e.held;
    if (!readStoredLessons(cwd).some(l => l.evidence.some(counts))) return;
    updateLessons(cwd, lessons => {
        for (const lesson of lessons.filter(l => l.evidence.some(counts))) {
            lesson.evidence = lesson.evidence.map(e => (counts(e) ? { ...e, held: true as const } : e));
            settle(lesson);
        }
    });
}
