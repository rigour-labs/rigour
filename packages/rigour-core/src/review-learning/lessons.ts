/**
 * Review lessons: what a team's reviews taught, ready to hand to the next agent
 * and judge.
 *
 * Evidence only. Every review point, a person's, an AI's posted under a person's
 * login, or a bot's, is a candidate; who wrote it is recorded, never the gate. A
 * candidate becomes a lesson when a person says so (lessonState): they accept it, or
 * say yes to the rule behind their own correction. A later fix to the lines it pointed
 * at, or the same point recurring across pull requests by different authors, is evidence
 * shown to that person, never a promotion. A person rejecting it makes it an anti-lesson
 * the judges are told is settled. Every piece of evidence stays on the lesson. Lessons stay in the
 * repository's .rigour/ folder and are sent nowhere except to the user's own model.
 */
import { spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Git, ReviewBody, ReviewComment } from './acted-on.js';
import { readBody, withoutEmphasis } from './review-points.js';
import { withFileLock, writeJsonAtomic } from '../utils/file-lock.js';
import { personDir } from '../person/person-dir.js';
import { foldTeamDecisions, readTeamDecisionCache } from './team-decisions.js';
import { countedLessons, LESSONS_FILE, nameOf, recordLessonDecision, type Decider } from './counted-lessons.js';
import { filesNamed, reachesFile, type LessonReach } from './lesson-reach.js';
import { hasLessonCutoff, lessonsAtCutoff } from './lesson-cutoff.js';
import { notARequest, raisesSomething, skippedByPlace, type NotRequestReason } from './requests.js';
import { sharedFile, sharedFileToWrite } from '../utils/shared-files.js';
import { readStateFile } from '../review/trusted-state.js';

const MIN_TEXT = 12;
const MAX_TEXT = 220;
/** Why a lesson was reworded, when a person said it themselves: nothing read or written later replaces those words. */
const OWN_WORDS = 'their own words';
const MAX_SYMBOLS = 8;
/**
 * Recurrence is evidence only when independent: the same point on this many pull requests,
 * by this many different authors, raised by different reviewers or by one person in different words
 * (a senior re-raising a standard counts; a bot rewording its own point on every pull request does not).
 */
const RECUR_PRS = 2;
const RECUR_AUTHORS = 2;
/** One reviewer raising a point again counts only across this many pull requests, this many days apart. */
const ONE_REVIEWER_PRS = 3;
const ONE_REVIEWER_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A person's keeping of a verified lesson: its reach, its wording, a check compiled from it. One recurrence had promoted stays a lesson then. */
const KEPT_BY_A_PERSON = new Set<EvidenceKind>(['scoped', 'reworded', 'compiled']);
/** Team standards served with a change, on top of the lessons about its files (an agent's question; a judge takes more), and the words they must share with it. */
const MAX_STANDARDS = 3;
/** Repository standards (scope `repo`) served with every change, most-raised first. */
const REPO_STANDARDS = 10;
const STANDARD_WORDS = 2;
/** Words that say nothing about what a rule or a change is about. */
const PLAIN_WORDS = new Set(['when', 'that', 'this', 'with', 'from', 'before', 'after', 'every', 'their', 'them', 'than', 'each', 'only', 'into', 'rather', 'instead', 'should', 'make', 'keep', 'sure', 'does', 'what', 'which', 'there', 'these', 'those', 'such', 'more', 'other', 'same', 'then', 'also', 'both', 'must', 'never', 'always', 'once', 'been', 'have', 'will', 'your', 'about', 'over', 'under', 'change', 'changes', 'code', 'value', 'values', 'data', 'true', 'false', 'null', 'undefined', 'return', 'const', 'function', 'export', 'import', 'await', 'async', 'string', 'number', 'type']);
/** Lessons from these teach about one document, test or config file, not about code that will change again. */
const NOT_CODE = /(\.(md|mdx|txt|ya?ml|json|lock|snap)$)|(\.(test|spec)\.[cm]?[jt]sx?$)|(^|\/)(__tests__|docs?|migrations|\.github)\//i;
const NOT_SYMBOLS = new Set(['this', 'that', 'with', 'from', 'return', 'const', 'await', 'async', 'function', 'true', 'false', 'null', 'undefined', 'string', 'number', 'boolean', 'export', 'import', 'type', 'interface', 'else', 'when', 'then', 'should', 'line', 'lines']);

/**
 * One piece of a lesson's evidence trail:
 *   point     a review point making it (the candidate's own source; weak, but it can recur);
 *   outcome   a later commit fixed the lines the point named, or the pull request was reverted;
 *   counter   the lines shipped unchanged and nothing needed fixing within the window;
 *   correction  a person changed what an agent wrote and said yes to the rule behind it (corrections.ts): it makes a lesson;
 *   accepted / rejected   a person decided (`rigour learn-reviews --promote / --reject`): rejected tells the judges the
 *             team decided against it;
 *   not-a-rule a person judged it a one-off for that pull request, not a practice either way (`--not-a-rule`): the
 *             lesson is dropped, never served and never told to the judges as rejected;
 *   took-back a person took back the last decision (`--take-back`): a candidate again, nothing deleted;
 *   norule    the rule writer found no rule in it (a report, a template, a one-off): never promoted again;
 *   followup  a later fix touched the point's file, with nothing else to show it was this point (outcome-evidence.ts):
 *             recorded, never enough on its own;
 *   lines     a later fix changed the point's own lines (outcome-evidence.ts): shown for a person to promote or dismiss,
 *             never a promotion on its own (a fix on the same lines is often unrelated work);
 *   dismissed a person looked at that evidence and set it aside: the lesson stays as it was;
 *   reclassified  a lesson an outcome alone had promoted, back to a candidate when outcomes stopped promoting (once);
 *   against   a later pull request a review found repeating the lesson merged anyway and settled clean;
 *   demoted   enough independent `against` pull requests took back a lesson evidence had promoted: a candidate again,
 *             until a person promotes it;
 *   overruled a person replied to Rigour's own comment that the finding is wrong here, and why (review-replies.ts):
 *             shown for a person to decide, never a decision;
 *   reply-approved  someone GitHub says has write access confirmed that reply in its thread: the team decided against
 *             the finding, unless it is `held` for an sme or owner.
 * A record from before evidence kinds has none: it is a `point`.
 */
export type EvidenceKind = 'point' | 'outcome' | 'counter' | 'correction' | 'accepted' | 'rejected' | 'not-a-rule' | 'took-back' | 'norule' | 'followup' | 'lines' | 'dismissed' | 'against' | 'demoted' | 'reclassified' | 'compiled' | 'reworded' | 'scoped' | 'overruled' | 'reply-approved';

export interface LessonEvidence {
    kind?: EvidenceKind;
    pr: number;
    /** The review comment or review-body point (or, for a decision, what decided it). */
    comment: string;
    /** Who wrote the point, or who decided. */
    author: string;
    /** `correction`: the name the person who made it goes by (their git user.name). */
    name?: string;
    /** A review bot's login (a GitHub App), or a person's (whose text may itself be an AI's): metadata, never a gate. */
    source?: 'person' | 'bot';
    /**
     * A point by a review bot the team marked trusted (`review.trusted_bots`): listed and served like a person's
     * candidate, never hidden as a bot's; never counted toward recurrence, so a person still decides its promotion.
     */
    trusted?: true;
    /** Who wrote the pull request: recurrence counts only across different authors. */
    prAuthor?: string;
    /** Whether the pull request changed the lines before merging: not evidence (agents apply comments on their own), recorded. */
    actedOn?: boolean;
    /** The comment was edited at or after `--until`: GitHub serves only its edited text, so this point may say more than it did then. */
    editedAfterUntil?: true;
    /** When the point was posted on GitHub (not when it was learned, which is `at`): how far apart one reviewer's points are. */
    postedAt?: string;
    /** The person's own words, kept when a rule was written from them (rules-from-reviews.ts). */
    said?: string;
    /** A point's own words, as it was made (each point merged into a lesson keeps its own). */
    text?: string;
    /** What the evidence was: the fixing commit, the window, who decided and why. */
    detail?: string;
    /** A teammate's decision this clone received (team-decisions.ts): who, by display name, and when the team database got it. Never in the store. */
    team?: { name: string; receivedAt: string };
    /** Where a person decision falls among the others, set when team decisions are folded in; without it, the trail's order. Never in the store. */
    order?: number;
    /** `scoped`: the files a person named for its reach, a folder or a glob in one (lesson-reach.ts). */
    files?: string;
    /** `reply-approved`: the overruling reply it confirms. */
    replyTo?: string;
    /** `reply-approved`: evidence for a person to decide on, not a decision (a team database's sme or owner decides, or it is about a lesson of its own). */
    held?: true;
    /** A reply edited or deleted on GitHub after it was read: it counts for nothing, and its words are dropped. */
    withdrawn?: true;
    at?: string;
}

export interface ReviewLesson {
    id: string;
    text: string;
    file: string;
    symbols: string[];
    /** `rejected`: an anti-lesson, a point the team decided against. */
    /** dropped: a person judged it not a rule (a one-off task for one pull request); kept, never served. */
    state: 'candidate' | 'verified' | 'rejected' | 'dropped';
    /** Which evidence made it a lesson. */
    promotedBy?: 'outcome' | 'correction' | 'person' | 'recurrence' | 'legacy';
    /**
     * How far a person set it to reach (scopeLesson): `folder`, every change in the lesson's folder, or to the files they
     * named (lesson-reach.ts); `repo`, every change, a standard for the whole repository. Absent: its file (or, with no file, a standard served by its words).
     */
    scope?: 'folder' | 'repo';
    evidence: LessonEvidence[];
    /** The key of the Rigour finding people overruled in a pull request thread (review-replies.ts): this lesson is that finding, and no review point joins it. */
    finding?: string;
    /**
     * A habit of the team a person confirmed (habits/habit-lessons.ts): what it is about, the glob of the files it is for,
     * and whether it was counted in the code. Told to agents before they write, never checked, and no review point joins it.
     */
    habit?: { about: string; files: string; code?: true };
    /** Its wording came from the team database, taken into this store for a decision made here (storedOrAdopted): never this repository's own to publish. */
    fromTeam?: true;
    /**
     * A corrected wording a newer version derived from the lesson's own comment, waiting for a person. A lesson
     * a person decided keeps the wording they decided on until they take this one (acceptSuggestedText).
     */
    suggestedText?: string;
    /** Why there is a suggestion: `parser fix`, a newer version reading the comment better. */
    suggestedWhy?: string;
    /** Where the point sits in the commit it was made on, for outcome evidence (inline comments only). */
    at?: { commit: string; start: number; end: number };
    createdAt: string;
    updatedAt: string;
}

/**
 * A lesson's state from its evidence trail: a person's decision, then a person's correction. Everything else, an outcome
 * and the same point raised again included, is evidence for a person to decide on, never a promotion. A record from
 * before evidence kinds keeps the state it had.
 */
/** The person decisions that settle a lesson's state. */
const STATE_DECISIONS = new Set<EvidenceKind>(['accepted', 'rejected', 'not-a-rule', 'took-back']);
/** What people reply in a pull request thread (review-replies.ts). */
export const REPLY_KINDS = new Set<EvidenceKind>(['overruled', 'reply-approved']);
/** A lesson people overruled on this many pull requests since a person last decided on it is flagged for one to look at. */
const OVERRULED_PRS = 2;

/** Whether evidence settles a lesson's state: a person's decision, or a thread approval that is neither held nor withdrawn. */
function settles(e: LessonEvidence): boolean {
    return !!e.kind && (STATE_DECISIONS.has(e.kind) || (e.kind === 'reply-approved' && !e.held && !e.withdrawn));
}

/** Whether a person looked at the lesson and decided: what settles it, or setting its evidence aside. */
export function holdsDecision(e: LessonEvidence): boolean {
    return settles(e) || e.kind === 'dismissed';
}

/**
 * The person decision that settles a lesson's state: the last accepted, rejected, not-a-rule or took-back, by `order`
 * when team decisions are folded in (team-decisions.ts), else the trail's order.
 */
export function lastDecision(lesson: ReviewLesson): LessonEvidence | undefined {
    return lesson.evidence.filter(settles)
        .reduce<LessonEvidence | undefined>((a, b) => (!a || (b.order ?? 0) >= (a.order ?? 0) ? b : a), undefined);
}

export function lessonState(lesson: ReviewLesson): Pick<ReviewLesson, 'state' | 'promotedBy'> {
    const kinds = new Set(lesson.evidence.map(e => e.kind));
    // A reply says nothing about how a record from before evidence kinds came to be: it keeps the state it had.
    if (!lesson.evidence.some(e => e.kind && !REPLY_KINDS.has(e.kind))) return lesson.state === 'verified' ? { state: 'verified', promotedBy: lesson.promotedBy ?? 'legacy' } : { state: lesson.state };
    const last = lastDecision(lesson);
    if (last?.kind === 'rejected' || last?.kind === 'reply-approved') return { state: 'rejected' };
    if (last?.kind === 'accepted') return { state: 'verified', promotedBy: 'person' };
    if (last?.kind === 'not-a-rule') return { state: 'dropped' };
    // Taken back: undecided again, as a person said; evidence does not decide over them until they or someone decides.
    if (last?.kind === 'took-back') return { state: 'candidate' };
    if (kinds.has('norule')) return { state: 'candidate' };
    // Taken back by evidence (outcome-evidence.ts): a person's decision above is the only way back.
    if (kinds.has('demoted')) return { state: 'candidate' };
    if (kinds.has('correction')) return { state: 'verified', promotedBy: 'correction' };
    if (kinds.has('counter') || raisedByNoPerson(lesson)) return { state: 'candidate' };
    // A person who kept a lesson an earlier version had promoted (its reach, its wording, a compiled check) decided.
    if (lesson.state === 'verified' && lesson.evidence.some(e => e.kind && KEPT_BY_A_PERSON.has(e.kind))) return { state: 'verified', promotedBy: lesson.promotedBy };
    return { state: 'candidate' };
}

/**
 * Why this lesson does not count as raised again, in the rule's own words; undefined when it does. Only people's
 * points count: on two or more pull requests by different authors, raised by a second reviewer, or by one reviewer on
 * at least ONE_REVIEWER_PRS pull requests ONE_REVIEWER_DAYS or more apart (when each point was posted).
 */
function whyNotRecurring(lesson: ReviewLesson): string | undefined {
    const people = lesson.evidence.filter(e => (e.kind ?? 'point') === 'point' && e.source !== 'bot');
    if (people.length === 0) return BOTS_ONLY;
    const prs = new Set(people.map(e => e.pr)).size;
    if (prs < RECUR_PRS) return `raised by people on ${prs} pull request; needs ${RECUR_PRS} or more`;
    if (new Set(people.map(e => e.prAuthor).filter(Boolean)).size < RECUR_AUTHORS) return `raised on pull requests by one author; needs ${RECUR_AUTHORS} or more authors`;
    if (new Set(people.map(e => e.author).filter(Boolean)).size >= 2) return undefined;
    const needs = `needs ≥${ONE_REVIEWER_PRS} PRs over ≥${ONE_REVIEWER_DAYS} days or a second reviewer`;
    const times = people.map(e => Date.parse(e.postedAt ?? ''));
    if (times.some(Number.isNaN)) return `one reviewer, ${prs} PRs, when they were posted not recorded; ${needs}`;
    const days = Math.floor((Math.max(...times) - Math.min(...times)) / DAY_MS);
    return prs >= ONE_REVIEWER_PRS && days >= ONE_REVIEWER_DAYS ? undefined : `one reviewer, ${prs} PRs over ${days} days; ${needs}`;
}

/** Who raised a candidate nobody decided on, and where, once people raised it again and again: the best evidence there is for a person to look at. */
export function raisedAgain(lesson: ReviewLesson): string | undefined {
    if (lesson.state !== 'candidate' || lesson.evidence.some(holdsDecision) || whyNotRecurring(lesson)) return undefined;
    const people = lesson.evidence.filter(e => (e.kind ?? 'point') === 'point' && e.source !== 'bot');
    const list = (of: unknown[]) => [...new Set(of)].filter(Boolean).join(', ');
    return `raised by ${list(people.map(e => e.author)) || 'people'} on ${list(people.map(e => `#${e.pr}`))}`;
}

/**
 * Every point on the lesson came from a review bot the team did not mark trusted: it is recorded, but never verified,
 * served or listed by default until a person decides. A trusted bot's point counts as a person's here (review.trusted_bots).
 */
export function raisedOnlyByBots(lesson: ReviewLesson): boolean {
    const points = lesson.evidence.filter(e => (e.kind ?? 'point') === 'point');
    return points.length > 0 && points.every(e => e.source === 'bot' && !e.trusted);
}

/** Every point came from a review bot, trusted or not. */
function raisedByNoPerson(lesson: ReviewLesson): boolean {
    const points = lesson.evidence.filter(e => (e.kind ?? 'point') === 'point');
    return points.length > 0 && points.every(e => e.source === 'bot');
}

/** A sentence that tells the author what to do, not only what is wrong. */
const INSTRUCTION = /^(?:please\s+)?(?:use|pick|avoid|don'?t|do not|never|always|make|keep|move|read|filter|check|change|drop|add|remove|pass|split|prefer|replace|rename|derive|select|return|validate|extract|bound|lock)\b|\b(?:should|must|instead)\b/i;

/**
 * The point of a review comment: its bold title, else its first sentence and, when that only says what is
 * wrong, the first later sentence that says what to do. Without tool output or markup.
 */
export function lessonText(body: string): string {
    const cleaned = withoutBlocks(body)
        .split('\n')
        .filter(line => !/^\s*(_[^_]+_\s*\|?\s*)+$/.test(line) && !/^\s*[🏁💡🧩🔇🧰📝⚠️🛠️]/u.test(line))
        .filter(line => !/^\s*#*\s*\**\s*(low|medium|high|critical)\s+severity\s*\**\s*$/i.test(line))
        .join('\n');
    const bold = /\*\*(.+?)\*\*/.exec(cleaned)?.[1]?.trim();
    const sentences = cleaned.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/);
    // Thanks, praise or a status first ("Fixed in 1a2b3c4. The retry still runs twice."): the point is what is raised after it.
    const raised = sentences.findIndex(raisesSomething);
    const before = sentences.slice(0, Math.max(0, raised)).map(s => notARequest(s, 'inline'));
    const point = before.length && before.every(why => why && why !== 'review tool status') ? sentences.slice(raised) : sentences;
    const instruction = INSTRUCTION.test(point[0] ?? '') ? undefined : point.slice(1).find(s => INSTRUCTION.test(s));
    const text = bold || [point[0] ?? '', instruction ?? ''].filter(Boolean).join(' ');
    return pointText(withoutEmphasis(text)).slice(0, MAX_TEXT).trim();
}

/** A comment without what is not its prose: hidden comments, collapsed blocks and code blocks. */
export function withoutBlocks(body: string): string {
    let text = body.replace(/<!--[\s\S]*?-->/g, '');
    // Innermost first: tools put collapsed blocks inside collapsed blocks.
    for (let before = ''; before !== text;) [before, text] = [text, text.replace(/<details\b[^>]*>(?:(?!<details\b)[\s\S])*?<\/details>/gi, '')];
    return text.replace(/```[\s\S]*?```/g, '');
}

/**
 * A point's words without a review bot's scaffolding (`In src/a.ts around lines 10-12:`), or '' when
 * nothing but a path or a location is left: a file name alone teaches nothing.
 */
function pointText(text: string): string {
    const bare = text.trim().replace(/^(in\s+\S+\s+)?around\s+lines?\s+[\d\s,–-]+:\s*/i, '').trim();
    return /^[`'"]?[\w@.~/[\]()+-]+[`'"]?:?$/.test(bare) ? '' : bare;
}

/** Identifiers a lesson is about: those the comment names, then those on the lines it pointed at. */
export function lessonSymbols(body: string, codeLines: string[]): string[] {
    const named = [...body.matchAll(/`([A-Za-z_$][\w$.]*)(?:\([^()\n]*\))?`/g)].map(m => m[1].split('.').pop()!);
    const onLines = codeLines.join('\n').match(/[A-Za-z_$][\w$]{3,}/g) ?? [];
    const symbols: string[] = [];
    for (const symbol of [...named, ...onLines]) {
        if (!NOT_SYMBOLS.has(symbol.toLowerCase()) && !symbols.includes(symbol)) symbols.push(symbol);
        if (symbols.length >= MAX_SYMBOLS) break;
    }
    return symbols;
}

/** Told why a point asking for nothing was skipped (requests.ts), so learning can count it. */
export type OnSkip = (reason: NotRequestReason) => void;

export function lessonFromComment(git: Git, comment: ReviewComment, at = new Date().toISOString(), onSkip?: OnSkip): ReviewLesson | undefined {
    const text = lessonText(comment.body);
    if (text.length < 12) return undefined;
    const skip = notARequest(text, 'inline');
    if (skip) {
        onSkip?.(skip);
        return undefined;
    }
    let codeLines: string[] = [];
    try {
        codeLines = git(['show', `${comment.commit}:${comment.path}`]).split('\n').slice(comment.start - 1, comment.end);
    } catch {
        // The file at that commit is unavailable: the comment's own identifiers still describe it.
    }
    return {
        id: crypto.createHash('sha256').update(`${comment.path}\u0000${normalize(text)}`).digest('hex').slice(0, 12),
        text, file: comment.path, symbols: lessonSymbols(comment.body, codeLines), state: 'candidate',
        evidence: [{ kind: 'point', pr: comment.prNumber, comment: comment.id, author: comment.author, ...pointMeta(comment), text, at }],
        at: { commit: comment.commit, start: comment.start, end: comment.end }, createdAt: at, updatedAt: at,
    };
}

/**
 * Candidate lessons from a review body's points. A point naming a path is about that file; one naming
 * only a file the PR changed after the review (by its name) is about that file; a point naming none is
 * a team standard (file ''), served with any change it is about once evidence makes it a lesson.
 * Whether files changed after it is recorded, not required.
 */
export function lessonsFromReview(review: ReviewBody, changedAfter: string[], at = new Date().toISOString(), onSkip?: OnSkip): ReviewLesson[] {
    return readBody(review.body).flatMap(({ text: point, place }, i) => {
        const text = pointText(withoutEmphasis(point)).slice(0, MAX_TEXT).trim();
        if (text.length < 12) return [];
        // The point's own shape first (a tool's status line is that wherever it sits); then its place.
        const own = notARequest(point, 'body');
        const skip = own === 'review tool status' ? own : skippedByPlace(point, place, review.trusted ? 'person' : review.source) ?? own;
        if (skip) {
            onSkip?.(skip);
            return [];
        }
        const named = /(?:^|[\s`(])((?:[\w.-]+\/)+[\w.-]+\.\w+)/.exec(point)?.[1];
        const file = named ?? changedAfter.find(f => text.includes(path.posix.basename(f))) ?? '';
        return [{
            id: crypto.createHash('sha256').update(`${file}\u0000${normalize(text)}`).digest('hex').slice(0, 12),
            text, file, symbols: lessonSymbols(point, []), state: 'candidate' as const,
            evidence: [{ kind: 'point' as const, pr: review.prNumber, comment: `review-${review.id}-${i}`, author: review.author, ...pointMeta(review), actedOn: changedAfter.length > 0, text, at }], createdAt: at, updatedAt: at,
        }];
    });
}

/**
 * Add lessons to the store. The same lesson again (isSameLesson: the same text, the same review
 * comment, or the same file with two shared symbols) adds evidence; acted on in enough PRs, it is
 * verified.
 */
export function mergeLessons(existing: ReviewLesson[], incoming: ReviewLesson[]): { lessons: ReviewLesson[]; added: number; verified: number } {
    const lessons = existing.map(l => ({ ...l, evidence: [...l.evidence] }));
    let added = 0;
    for (const lesson of incoming) {
        const same = lessons.find(l => isSameLesson(l, lesson));
        if (!same) {
            lessons.push({ ...lesson, evidence: [...lesson.evidence] });
            added++;
            continue;
        }
        for (const e of lesson.evidence) {
            const at = same.evidence.findIndex(x => x.comment === e.comment && x.kind === e.kind);
            if (at === -1) same.evidence.push(e);
            else same.evidence[at] = retrusted(same.evidence[at], e);
        }
        refreshText(same, lesson);
        same.updatedAt = lesson.updatedAt;
    }
    let verified = 0;
    for (const lesson of lessons) {
        const before = lesson.state;
        Object.assign(lesson, lessonState(lesson));
        if (lesson.state === 'verified' && before !== 'verified') verified++;
    }
    return { lessons, added, verified };
}

/** A bot's point read again takes the team's trust list as it is now (review.trusted_bots): a copy, added or taken off. */
function retrusted(known: LessonEvidence, read: LessonEvidence): LessonEvidence {
    if (read.kind !== 'point' || read.source !== 'bot' || !!known.trusted === !!read.trusted) return known;
    const { trusted: _old, ...rest } = known;
    return read.trusted ? { ...rest, trusted: true } : rest;
}

/** Whether a lesson carries the review point `point` (the same comment on the same pull request). */
function hasPoint(lesson: ReviewLesson, point: LessonEvidence): boolean {
    return lesson.evidence.some(x => x.kind === 'point' && x.pr === point.pr && x.comment === point.comment);
}

/** Whether a person said it in their own words (rewordLesson). */
export const inTheirWords = (lesson: ReviewLesson): boolean => lesson.evidence.some(e => e.kind === 'reworded' && !!e.detail?.startsWith(OWN_WORDS));

/** A person accepted, rejected or dismissed it, or approved or took back a check compiled from it. */
function decidedByPerson(lesson: ReviewLesson): boolean {
    return lesson.evidence.some(e => e.kind === 'accepted' || e.kind === 'rejected' || e.kind === 'dismissed' || e.kind === 'compiled');
}

/**
 * Re-read from the comment it was learned from, an undecided lesson takes the text this version derives; its id
 * and evidence stay. One a person decided keeps the wording they decided on, and the new one waits as a
 * suggestion for them. One they put in their own words keeps those. A later comment merged into a lesson never rewrites it.
 */
function refreshText(stored: ReviewLesson, lesson: ReviewLesson): void {
    const origin = stored.evidence.find(e => e.kind === 'point');
    if (stored.id === lesson.id || !origin || !hasPoint(lesson, origin) || inTheirWords(stored)) return;
    if (lesson.text === stored.text) {
        delete stored.suggestedText;
        delete stored.suggestedWhy;
    } else if (decidedByPerson(stored)) {
        stored.suggestedText = lesson.text;
        stored.suggestedWhy = 'parser fix';
    } else stored.text = lesson.text;
}

/**
 * The same lesson: the same id; the same review comment read again, whatever text an earlier version took from it;
 * shared names on another pull request (two points on one pull request are two points); or a team standard in the
 * same words.
 */
function isSameLesson(stored: ReviewLesson, lesson: ReviewLesson): boolean {
    if (stored.id === lesson.id) return true;
    // An overruled finding of Rigour's is only itself: a review point that shares its names is not about it.
    if (stored.finding || stored.habit) return false;
    if (stored.evidence.some(e => e.kind === 'point' && hasPoint(lesson, e))) return true;
    const otherPr = !stored.evidence.some(e => lesson.evidence.some(x => x.pr === e.pr));
    if (stored.file === lesson.file && shared(stored.symbols, lesson.symbols) >= 2 && otherPr) return true;
    return !stored.file && !lesson.file && sameWords(stored.text, lesson.text);
}

export interface ChangeShape {
    files: string[];
    /** Identifiers in the changed code. */
    symbols: Set<string>;
    byFile?: Map<string, Set<string>>;
}

/**
 * Lessons that apply to a change, best first. A lesson applies when the change
 * touches its file, or shares at least two specific identifiers with it; a
 * shared directory only breaks ties. Lessons about docs, tests or config never
 * apply to other files. One a person named files for applies to those and no others.
 * A team standard (a lesson with no file) applies by its words; the best few follow
 * the file lessons.
 */
export function matchLessons(lessons: ReviewLesson[], change: ChangeShape, options: { includeCandidates?: boolean; limit?: number; standards?: number; perFile?: number; excludePr?: number } = {}): ReviewLesson[] {
    // A lesson whose only evidence is the pull request under review is already in front of the judge as the reviewer's own points.
    if (options.excludePr !== undefined) lessons = lessons.filter(l => !l.evidence.length || l.evidence.some(e => e.pr !== options.excludePr));
    const inPlay = (l: ReviewLesson) => l.state === 'verified' || (!!options.includeCandidates && l.state === 'candidate' && !raisedOnlyByBots(l));
    // A person made these the repository's standards: every change gets them, whatever its files or words; most-raised first.
    const repo = lessons
        .filter(l => l.scope === 'repo' && inPlay(l))
        .sort((a, b) => prCount(b) - prCount(a) || b.evidence.length - a.evidence.length)
        .slice(0, REPO_STANDARDS);
    lessons = lessons.filter(l => l.scope !== 'repo');
    const dirs = new Set(change.files.map(f => path.posix.dirname(f)));
    const placed = (l: ReviewLesson) => change.files.some(f => reachesFile(l, f));
    const named = (l: ReviewLesson) => filesNamed(l) !== undefined;
    // A file can own unrelated features. When both sides name specific concepts, require some
    // overlap. A person's explicit scope still takes precedence, as does a file-only query.
    const relevant = (l: ReviewLesson) => {
        const here = placed(l);
        // A person's reach must agree with enforcement, even if another file
        // happens to use exactly the same helper names.
        if (l.scope || named(l)) return here;
        if (!l.file || NOT_CODE.test(l.file)) return false;
        if (!here) return l.promotedBy !== 'person' && l.promotedBy !== 'correction';
        const symbols = change.byFile?.get(l.file) ?? change.symbols;
        const specific = l.symbols.filter(isSpecific);
        if (!specific.length || specific.some(s => symbols.has(s))) return true;
        const words = new Set([...symbols].flatMap(meaningfulWords));
        if (!words.size) return true;
        // A shared prefix (retryOrder / cancelOrder) is insufficient on its own.
        const topics = new Set([...specific, l.text].flatMap(meaningfulWords));
        const shared = [...topics].filter(word => words.has(word));
        return shared.length >= 2 || shared.some(word => symbols.has(word) || topics.size === 1);
    };
    const scored = lessons
        .filter(l => inPlay(l) && relevant(l))
        .map(l => ({
            lesson: l,
            score: (placed(l) ? 3 : 0) + (dirs.has(path.posix.dirname(l.file)) ? 0.5 : 0)
                + 2 * l.symbols.filter(s => isSpecific(s) && (change.byFile?.get(l.file) ?? change.symbols).has(s)).length,
        }))
        .filter(s => s.score >= 3)
        .sort((a, b) => b.score - a.score || b.lesson.evidence.length - a.lesson.evidence.length);
    // A team standard (no file) applies when its words are the change's: its paths and the names on its added lines,
    // split into words. A rule about keyboard shortcuts says nothing to a change to a database job.
    const changeWords = new Set([...change.files.flatMap(f => f.split(/[/._-]+/)), ...change.symbols].flatMap(meaningfulWords));
    const standards = lessons
        .filter(l => !l.file && !named(l) && inPlay(l))
        .map(l => ({ lesson: l, shared: new Set(meaningfulWords(l.text)).size === 0 ? 0 : [...new Set(meaningfulWords(l.text))].filter(w => changeWords.has(w)).length }))
        .filter(s => s.shared >= STANDARD_WORDS)
        .sort((a, b) => b.shared - a.shared || b.lesson.evidence.length - a.lesson.evidence.length)
        .slice(0, options.standards ?? MAX_STANDARDS)
        .map(s => s.lesson);
    // On a large change, one file's many lessons must not crowd out another file's only one: a cap per file, then the total.
    const perFile = options.perFile ?? Infinity;
    const taken: ReviewLesson[] = [];
    const perFileCount = new Map<string, number>();
    for (const { lesson } of scored) {
        if (taken.length >= (options.limit ?? 5)) break;
        const of = lesson.file || lesson.id;
        const n = perFileCount.get(of) ?? 0;
        if (n >= perFile) continue;
        perFileCount.set(of, n + 1);
        taken.push(lesson);
    }
    return [...taken, ...repo, ...standards];
}

/** Pull requests a lesson was raised or acted on in. */
function prCount(lesson: ReviewLesson): number {
    return new Set(lesson.evidence.filter(e => (e.kind ?? 'point') === 'point').map(e => e.pr)).size;
}

/**
 * A person sets how far a lesson reaches: `repo` (every change), `folder` (every change in its folder), `file` (its own
 * file, as learned) or the files they name (lesson-reach.ts reachNamed). Recorded as evidence with who and why; it says nothing about whether the lesson is right.
 */
export function scopeLesson(cwd: string, id: string, reach: LessonReach, by: Decider, why = ''): ReviewLesson | undefined {
    return updateLessons(cwd, lessons => {
        const lesson = storedOrAdopted(cwd, lessons, id);
        if (!lesson) return undefined;
        const files = typeof reach === 'object' ? reach.files : undefined;
        const scope = typeof reach === 'object' ? 'folder' : reach;
        if (scope === 'folder' && !files && !lesson.file) throw new Error('this lesson was learned on no file, so it has no folder: name one (src/orders), or a glob');
        const at = new Date().toISOString();
        if (scope === 'file') delete lesson.scope;
        else lesson.scope = scope;
        decided(cwd, lesson, { kind: 'scoped', pr: lesson.evidence[0]?.pr ?? 0, comment: `scoped-${at}`, author: nameOf(by), detail: why ? `${scope}: ${why}` : scope, ...(files ? { files } : {}), at }, by);
        lesson.updatedAt = at;
        return lesson;
    });
}

/**
 * The stored lesson with this id, or one this clone knows only from its team, taken into the store so a person's
 * decision on it is recorded here: its wording, file and points, without the team's decisions (those stay received).
 */
export function storedOrAdopted(cwd: string, stored: ReviewLesson[], id: string): ReviewLesson | undefined {
    const found = stored.find(l => l.id === id);
    if (found) return found;
    const known = readLessons(cwd).find(l => l.id === id);
    if (!known) return undefined;
    const adopted: ReviewLesson = { ...known, fromTeam: true, evidence: known.evidence.filter(e => !e.team).map(({ order: _order, ...e }) => e) };
    Object.assign(adopted, lessonState(adopted));
    stored.push(adopted);
    return adopted;
}

/** RIGOUR_REVIEW_LESSONS points at a lessons file outside the clone (CI, or a team's shared copy); never in a backtest's worktree (lesson-cutoff.ts). */
export function lessonsPath(cwd: string): string {
    if (hasLessonCutoff(cwd)) return path.join(cwd, LESSONS_FILE);
    const explicit = process.env.RIGOUR_REVIEW_LESSONS?.trim();
    if (explicit) return explicit;
    const local = path.join(personDir(cwd), 'review-lessons.json');
    if (fs.existsSync(local)) return local;
    const shared = sharedFile(cwd, LESSONS_FILE);
    // Preserve existing stores. A new database-backed team keeps its local pending decisions outside Git.
    if (!fs.existsSync(shared) && (process.env.RIGOUR_TEAM_DATABASE_URL || readTeamDecisionCache(cwd))) return local;
    return shared;
}

/**
 * What this team knows: the store, with the decisions teammates shared folded in (team-decisions.ts). Every reader (the
 * brief, review, Studio) reads this; a writer reads readStoredLessons, so what the team sent never enters the store.
 * In a backtest's worktree, it is all as it was at the reviewed moment (lesson-cutoff.ts).
 */
export function readLessons(cwd: string): ReviewLesson[] {
    const stored = ownLessons(cwd).lessons;
    const team = readTeamDecisionCache(cwd);
    const past = lessonsAtCutoff(cwd, stored, team, lessonState);
    if (past) return past;
    return team?.decisions.length ? foldTeamDecisions(stored, team, lessonState) : stored;
}

/** Whether a store is this repository's own: the checkout's, or the one its worktrees share. */
const isOfThisRepository = (cwd: string, store: string): boolean => store === path.join(personDir(cwd), 'review-lessons.json') || store === path.join(cwd, LESSONS_FILE) || store === sharedFile(cwd, LESSONS_FILE);

/** Stores this process reads as a trusted commit has them (trustLessonsAt), by path; `null` where that commit has none. */
const trustedStores = new Map<string, string | null>();

/**
 * An independent review reads the lessons as its base has them, never as the change left them: a pull request that
 * commits `.rigour/review-lessons.json` could otherwise tell its own judge that a finding is settled. Only for a store
 * git tracks: one it does not is this machine's own, and RIGOUR_REVIEW_LESSONS names a file outside the change.
 */
export function trustLessonsAt(cwd: string, ref: string): void {
    const store = lessonsPath(cwd);
    if (!isOfThisRepository(cwd, store)) return;
    const tracked = spawnSync('git', ['ls-files', '--error-unmatch', '--', LESSONS_FILE], { cwd, stdio: 'ignore' }).status === 0;
    const atBase = readStateFile(cwd, LESSONS_FILE, ref);
    if (tracked || atBase !== null) trustedStores.set(path.resolve(store), atBase);
}

/**
 * This clone's lessons with the decisions that count (counted-lessons.ts), and what does not. A store outside the
 * clone, one read at a trusted commit and a backtest's are taken as they are.
 */
export function ownLessons(cwd: string): ReturnType<typeof countedLessons> {
    const stored = readStoredLessons(cwd);
    const store = lessonsPath(cwd);
    if (!isOfThisRepository(cwd, store) || trustedStores.has(path.resolve(store)) || hasLessonCutoff(cwd)) return { lessons: stored, left: [] };
    return countedLessons(cwd, stored, lessonState);
}

/** What the store file says, every decision in it whether it counts or not: for whoever writes it back. */
export function readStoredLessons(cwd: string): ReviewLesson[] {
    try {
        const store = lessonsPath(cwd);
        const trusted = trustedStores.get(path.resolve(store));
        const parsed = JSON.parse(trusted === undefined ? fs.readFileSync(store, 'utf8') : trusted ?? '{}');
        return Array.isArray(parsed?.lessons) ? parsed.lessons.map(reclassified) : [];
    } catch {
        return [];
    }
}

/**
 * What a person is asked to decide, from the last of a lesson's evidence and decisions; undefined when nothing waits on
 * them. On a candidate: taken back by evidence (`demoted`), back to a candidate when outcomes stopped promoting
 * (`reclassified`), a later fix on its lines (`lines`), or a reply in a pull request thread (`overruled`, a held
 * `reply-approved`). On a lesson: people keep overruling it (overruledSince); it stays a lesson until they decide.
 * Studio and the outcome numbers read it, so they never disagree.
 */
export function pendingDecision(lesson: ReviewLesson): LessonEvidence | undefined {
    if (lesson.state === 'verified') return overruledSince(lesson);
    if (lesson.state !== 'candidate') return undefined;
    const last = lesson.evidence.filter(e => !e.withdrawn && (holdsDecision(e) || (!!e.kind && AWAITS_A_PERSON.has(e.kind)))).at(-1);
    return last && !holdsDecision(last) ? last : undefined;
}

const AWAITS_A_PERSON = new Set<EvidenceKind>(['demoted', 'lines', 'reclassified', 'overruled', 'reply-approved']);

/** The reply that flags a lesson: an approved one, or the last of those on OVERRULED_PRS pull requests, since a person last decided. */
function overruledSince(lesson: ReviewLesson): LessonEvidence | undefined {
    const decided = lesson.evidence.reduce((at, e, i) => (holdsDecision(e) ? i : at), -1);
    const replies = lesson.evidence.slice(decided + 1).filter(e => !!e.kind && REPLY_KINDS.has(e.kind) && !e.withdrawn);
    const approved = replies.filter(e => e.kind === 'reply-approved').at(-1);
    return approved ?? (new Set(replies.map(e => e.pr)).size >= OVERRULED_PRS ? replies.at(-1) : undefined);
}

/**
 * A candidate only review bots raised: hidden from the default lists (`--list`, Studio) and counted instead. Who
 * raised it comes only from its review points: outcome evidence (a later fix on its lines) never makes it a
 * person's. One taken back or reclassified stays in view, so the reason a lesson went back is seen.
 */
export function quietBotCandidate(lesson: ReviewLesson): boolean {
    const pending = pendingDecision(lesson);
    return lesson.state === 'candidate' && raisedOnlyByBots(lesson) && (!pending || pending.kind === 'lines');
}

/** Why a lesson an outcome alone had promoted is a candidate again. */
const RECLASSIFIED = 'promoted by the exact-line rule, which no longer promotes on its own';
/** The same for a lesson recurrence had promoted: on review bots' points alone, and on people's. */
const BOTS_ONLY = 'only review bots raised it (no person)';
const RECURRED = 'raised on several pull requests, which no longer makes it a lesson without a person';

/**
 * A lesson stored as verified by a rule that no longer promotes on its own, as every reader sees it now: an outcome
 * (a later fix on its lines, or a revert), or recurrence. Its state is worked out again from its evidence, and, when
 * that leaves it a candidate, one `reclassified` record says why. Never deleted, nothing else changed; the next write
 * keeps it. A person's decision, or their keeping of it, keeps a lesson verified.
 */
function reclassified(lesson: ReviewLesson): ReviewLesson {
    const byRecurrence = lesson.promotedBy === 'recurrence';
    if (lesson.state !== 'verified' || !(lesson.promotedBy === 'outcome' || byRecurrence)) return lesson;
    const next = lessonState(lesson);
    if (next.state === 'verified') return { ...lesson, ...next };
    const back: ReviewLesson = { ...lesson, state: 'candidate', promotedBy: undefined };
    if (lesson.evidence.some(e => e.kind === 'reclassified')) return back;
    const detail = byRecurrence ? whyNotRecurring(lesson) ?? RECURRED : RECLASSIFIED;
    return { ...back, evidence: [...lesson.evidence, { kind: 'reclassified', pr: lesson.evidence[0]?.pr ?? 0, comment: `reclassified-${lesson.id}`, author: '', detail, at: new Date().toISOString() }] };
}

/** Runs `work` holding the store's lock: two writers (a decision in Studio, a CLI run) never overwrite each other. */
function withStoreLock<T>(cwd: string, work: () => T): T {
    return withFileLock(lessonsPath(cwd), 'the review lessons store', work);
}

/** Writes the whole store at once: a reader sees the old file or the new one, never half of one. */
function writeStore(cwd: string, lessons: ReviewLesson[]): void {
    const file = lessonsPath(cwd);
    if (file === sharedFile(cwd, LESSONS_FILE)) sharedFileToWrite(cwd, LESSONS_FILE);
    writeJsonAtomic(file, { version: 1, lessons });
}

/**
 * Reads the store, applies `change` and writes it, under the lock: two writers (a decision in Studio, a CLI run, a team
 * sync) never overwrite each other. For short changes only; work that takes long (a model call, a git walk) reads,
 * works, and writes with writeLessons(cwd, lessons, read).
 */
export function updateLessons<T>(cwd: string, change: (lessons: ReviewLesson[]) => T): T {
    return withStoreLock(cwd, () => {
        const lessons = readStoredLessons(cwd);
        const result = change(lessons);
        writeStore(cwd, lessons);
        return result;
    });
}

/**
 * Writes the store from `read` (the lessons as this writer read them before working) and `lessons` (what it made of
 * them). What another writer changed in the meantime is kept: every lesson and every piece of evidence either side
 * added (nothing is ever removed), and for each other field, this writer's value only where it changed it. The state is
 * then worked out again from the evidence. There is no blind overwrite.
 */
export function writeLessons(cwd: string, lessons: ReviewLesson[], read: ReviewLesson[]): void {
    withStoreLock(cwd, () => writeStore(cwd, mergeConcurrent(read, lessons, readStoredLessons(cwd))));
}

/** Three-way: `ours` was made from `base`; `theirs` is the store now. */
function mergeConcurrent(base: ReviewLesson[], ours: ReviewLesson[], theirs: ReviewLesson[]): ReviewLesson[] {
    const before = new Map(base.map(l => [l.id, l]));
    const now = new Map(theirs.map(l => [l.id, l]));
    const merged = ours.map(mine => {
        const current = now.get(mine.id);
        now.delete(mine.id);
        if (!current) return mine;
        const was = before.get(mine.id);
        const result: ReviewLesson = { ...current };
        const fields = new Set([...Object.keys(mine), ...Object.keys(was ?? {})]) as Set<keyof ReviewLesson>;
        for (const key of fields) {
            if (key === 'evidence' || (key === 'text' && inTheirWords(current)) || JSON.stringify(mine[key]) === JSON.stringify(was?.[key])) continue;
            if (mine[key] === undefined) delete result[key];
            else (result as unknown as Record<string, unknown>)[key] = mine[key];
        }
        result.evidence = [...current.evidence.map(x => changedHere(x, mine.evidence, was?.evidence ?? []) ?? x), ...mine.evidence.filter(e => !current.evidence.some(x => x.kind === e.kind && x.comment === e.comment))];
        return { ...result, ...lessonState(result) };
    });
    return [...merged, ...now.values()];
}

/** This run's version of a piece of evidence it changed (it differs from what the run read), else undefined. */
function changedHere(current: LessonEvidence, mine: LessonEvidence[], base: LessonEvidence[]): LessonEvidence | undefined {
    const same = (e: LessonEvidence) => e.kind === current.kind && e.comment === current.comment;
    const ours = mine.find(same);
    const was = base.find(same);
    return ours && was && JSON.stringify(ours) !== JSON.stringify(was) ? ours : undefined;
}

/** Puts a person's decision on the lesson's trail, and in their record of what they decided (counted-lessons.ts). The caller has made sure a person is deciding. */
function decided(cwd: string, lesson: ReviewLesson, evidence: LessonEvidence, by: Decider): void {
    lesson.evidence.push(evidence);
    recordLessonDecision(cwd, lesson, evidence, by);
}

/**
 * A person's decision on a lesson, kept as evidence: accepted makes it a lesson, rejected an anti-lesson the judges are
 * told about, not-a-rule drops it (a one-off, not a practice either way), dismissed sets evidence aside, and took-back
 * returns a decided lesson to a candidate. Undefined for an unknown id; took-back throws when nothing was decided.
 */
export function decideLesson(cwd: string, id: string, decision: 'accepted' | 'rejected' | 'dismissed' | 'not-a-rule' | 'took-back', by: Decider, why = ''): ReviewLesson | undefined {
    return updateLessons(cwd, lessons => {
        const lesson = storedOrAdopted(cwd, lessons, id);
        if (!lesson) return undefined;
        if (decision === 'took-back' && !takeBackable(lesson)) throw new Error(`lesson ${id} has no decision to take back`);
        const at = new Date().toISOString();
        decided(cwd, lesson, { kind: decision, pr: lesson.evidence[0]?.pr ?? 0, comment: `${decision}-${at}`, author: nameOf(by), detail: why, at }, by);
        Object.assign(lesson, lessonState(lesson), { updatedAt: at });
        return lesson;
    });
}

/** Whether a person's last decision on a lesson (accepted, rejected or not a rule) can be taken back. */
export function takeBackable(lesson: ReviewLesson): boolean {
    const last = lastDecision(lesson);
    return !!last && last.kind !== 'took-back';
}

/** A person takes a decided lesson's suggested wording; who and the wording it replaced are kept as evidence. */
export function acceptSuggestedText(cwd: string, id: string, by: Decider): ReviewLesson | undefined {
    return reword(cwd, id, by, lesson => lesson.suggestedText && { text: lesson.suggestedText, why: lesson.suggestedWhy ?? 'reworded' });
}

/**
 * A person states a lesson in their own words, decided on or not; the comment's stay as its evidence. Whether it is a
 * lesson is still theirs to say (decideLesson). Throws when the words are no single short rule.
 */
export function rewordLesson(cwd: string, id: string, words: string, by: Decider): ReviewLesson | undefined {
    const text = words.replace(/\s+/g, ' ').trim();
    if (text.length < MIN_TEXT || text.length > MAX_TEXT) throw new Error(`say it in one sentence of ${MIN_TEXT} to ${MAX_TEXT} characters`);
    return reword(cwd, id, by, () => ({ text, why: OWN_WORDS }));
}

function reword(cwd: string, id: string, by: Decider, wording: (lesson: ReviewLesson) => { text: string; why: string } | '' | undefined): ReviewLesson | undefined {
    return updateLessons(cwd, lessons => {
        const lesson = storedOrAdopted(cwd, lessons, id);
        const to = lesson && wording(lesson);
        if (!lesson || !to) return undefined;
        const at = new Date().toISOString();
        decided(cwd, lesson, { kind: 'reworded', pr: lesson.evidence[0]?.pr ?? 0, comment: `reworded-${at}`, author: nameOf(by), detail: `${to.why}; was: ${lesson.text}`, at }, by);
        lesson.text = to.text;
        delete lesson.suggestedText;
        delete lesson.suggestedWhy;
        lesson.updatedAt = at;
        return lesson;
    });
}

/** An identifier specific enough to link two pieces of code: camelCase, snake_case, or long. */
export function isSpecific(symbol: string): boolean {
    return /[a-z][A-Z]|[A-Za-z]_[A-Za-z]/.test(symbol) || symbol.length >= 10;
}

function normalize(text: string): string {
    return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function shared(a: string[], b: string[]): number {
    return a.filter(s => b.includes(s)).length;
}

/** Two team standards are the same point when most of their words are: a reviewer rarely repeats a sentence exactly. */
function sameWords(a: string, b: string): boolean {
    const words = (t: string) => new Set(normalize(t).split(' ').filter(w => w.length >= 4));
    const x = words(a), y = words(b);
    if (x.size === 0 || y.size === 0) return false;
    const common = [...x].filter(w => y.has(w)).length;
    return common / Math.max(x.size, y.size) >= 0.6;
}

/** The meaningful words of a text or an identifier: `hasLaterAttempt` and "a later attempt" share later and attempt. */
export function meaningfulWords(text: string): string[] {
    return text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(w => w.length >= 4 && !PLAIN_WORDS.has(w));
}

/** Who made a point and on whose pull request: recorded with it, never a filter. */
function pointMeta(x: { source?: 'person' | 'bot'; trusted?: true; prAuthor?: string; actedOn?: boolean; editedAfterUntil?: true; postedAt?: string }): Pick<LessonEvidence, 'source' | 'trusted' | 'prAuthor' | 'actedOn' | 'editedAfterUntil' | 'postedAt'> {
    return { ...(x.source ? { source: x.source } : {}), ...(x.trusted ? { trusted: true as const } : {}), ...(x.prAuthor ? { prAuthor: x.prAuthor } : {}), ...(x.actedOn !== undefined ? { actedOn: x.actedOn } : {}), ...(x.editedAfterUntil ? { editedAfterUntil: true as const } : {}), ...(x.postedAt ? { postedAt: x.postedAt } : {}) };
}
