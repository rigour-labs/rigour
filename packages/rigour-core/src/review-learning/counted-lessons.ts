/**
 * The lessons as they count here. A lesson is settled by people: accepted, rejected, corrected, widened, reworded. Those
 * decisions are lines in `.rigour/review-lessons.json`, which an agent can write too, so one counts when the team's copy
 * has it or a person's record says they made it here (person/counted.ts). A lesson whose decisions do not count is read
 * as if they were not there; the file is never changed for it.
 */
import path from 'path';
import { countedKeys } from '../person/counted.js';
import { recordDecision, recordDecisions, type Decision } from '../person/decisions.js';
import { teamText } from '../person/team-base.js';
import type { EvidenceKind, LessonEvidence, ReviewLesson } from './lessons.js';

export const LESSONS_FILE = path.join('.rigour', 'review-lessons.json');

/** Who decided: a git email, and where when it was not at their terminal. */
export type Decider = string | Pick<Decision, 'by' | 'via'>;
export const nameOf = (who: Decider): string => (typeof who === 'string' ? who : who.by);

/** The evidence only a person gives. */
const PERSONS = new Set<EvidenceKind>(['accepted', 'rejected', 'not-a-rule', 'took-back', 'dismissed', 'correction', 'scoped', 'reworded', 'compiled', 'reply-approved']);
/** Replies in a thread leave a record from before evidence kinds as it was (lessonState). */
const REPLIES = new Set<EvidenceKind | undefined>(['overruled', 'reply-approved', undefined]);

type State = (lesson: ReviewLesson) => Pick<ReviewLesson, 'state' | 'promotedBy'>;

const reachOf = (e: LessonEvidence): string => /^(?:file|folder|repo)\b/.exec(e.detail ?? '')?.[0] ?? '';

/** A person's decision on a lesson, as their record names it. A correction's is the question they answered (corrections.ts). */
function keyOf(lesson: ReviewLesson, e: LessonEvidence): string {
    return e.kind === 'correction' ? e.comment : `${lesson.id}/${e.kind}${e.kind === 'scoped' ? `:${e.files ?? reachOf(e)}` : ''}/${e.comment}`;
}

const byAPerson = (lesson: ReviewLesson) => lesson.evidence.filter(e => e.kind && PERSONS.has(e.kind) && !e.team);

/** A settled state the evidence does not give: a record from before evidence kinds, or one written by hand. */
function bareState(lesson: ReviewLesson, state: State): string[] {
    const dated = lesson.evidence.some(e => !REPLIES.has(e.kind));
    return lesson.state !== 'candidate' && (!dated || state(lesson).state !== lesson.state) ? [`${lesson.id}/state/${lesson.state}`] : [];
}

/** The same for a reach with no word on who widened it. */
const bareReach = (lesson: ReviewLesson): string[] => (lesson.scope && !lesson.evidence.some(e => e.kind === 'scoped') ? [`${lesson.id}/reach/${lesson.scope}`] : []);

const keysOf = (lessons: ReviewLesson[], state: State) => lessons.flatMap(l => [...byAPerson(l).map(e => keyOf(l, e)), ...bareState(l, state), ...bareReach(l)]);
/** Those of `present` that count; the team's copy is read only when a person's record leaves some open. */
const countedOf = (cwd: string, present: string[], state: State) => countedKeys(cwd, 'lessons', 'lesson', present, () => keysOf(parsed(teamText(cwd, LESSONS_FILE)), state));

function parsed(text: string | null | undefined): ReviewLesson[] {
    try {
        const read = JSON.parse(text ?? '');
        return Array.isArray(read?.lessons) ? read.lessons.filter((l: Partial<ReviewLesson> | null) => typeof l?.id === 'string' && Array.isArray(l.evidence)) : [];
    } catch {
        return [];
    }
}

/** The stored lessons with only the decisions that count, and the keys of those that do not. */
export function countedLessons(cwd: string, stored: ReviewLesson[], state: State): { lessons: ReviewLesson[]; left: Array<{ lesson: ReviewLesson; key: string }> } {
    const present = keysOf(stored, state);
    const counted = countedOf(cwd, present, state);
    if (present.every(key => counted.has(key))) return { lessons: stored, left: [] };
    const left: Array<{ lesson: ReviewLesson; key: string }> = [];
    const lessons = stored.map(lesson => {
        const open = keysOf([lesson], state).filter(key => !counted.has(key));
        left.push(...open.map(key => ({ lesson, key })));
        if (open.length === 0) return lesson;
        const persons = new Set(byAPerson(lesson));
        const evidence = lesson.evidence.filter(e => !persons.has(e) || counted.has(keyOf(lesson, e)));
        const reach = evidence.findLast(e => e.kind === 'scoped');
        const scope = reach ? reachOf(reach) : counted.has(bareReach(lesson)[0]) ? lesson.scope : undefined;
        const { scope: _scope, promotedBy, ...bare } = lesson;
        const settled = bareReach(lesson).includes(open[0]); // only its reach is nobody's word
        const without: ReviewLesson = { ...bare, evidence, ...(scope && scope !== 'file' ? { scope: scope as ReviewLesson['scope'] } : {}), ...(settled ? { ...(promotedBy ? { promotedBy } : {}) } : { state: 'candidate' as const }) };
        return settled ? without : { ...without, ...state(without) };
    });
    return { lessons, left };
}

/** Records that a person decided on a lesson, beside the evidence that says so. */
export function recordLessonDecision(cwd: string, lesson: ReviewLesson, evidence: LessonEvidence, who: Decider): void {
    recordDecision(cwd, { kind: 'lesson', key: keyOf(lesson, evidence), answer: 'yes', by: nameOf(who), via: typeof who === 'string' ? 'terminal' : who.via });
}

/** A lesson written anew as a rule goes by a new id: the decisions that counted on it (`before`) count on it still (`after`, in the same order). */
export function carryDecisions(cwd: string, before: ReviewLesson[], after: ReviewLesson[], state: State): void {
    const counted = countedOf(cwd, keysOf(before, state), state);
    const moved = before.flatMap((was, i) => (after[i] && after[i].id !== was.id ? byAPerson(was).filter(e => counted.has(keyOf(was, e))).map(e => ({ key: keyOf(after[i], e), by: e.author || 'there before' })) : []));
    recordDecisions(cwd, moved.map(m => ({ kind: 'lesson', answer: 'yes', via: 'upgrade', ...m })));
}

/** The same for approvals GitHub's threads gave (review-replies.ts): each checked there for who may give it. */
export function recordThreadApprovals(cwd: string, given: Array<{ lesson: ReviewLesson; evidence: LessonEvidence }>): void {
    recordDecisions(cwd, given.map(({ lesson, evidence }) => ({ kind: 'lesson', key: keyOf(lesson, evidence), answer: 'yes', by: evidence.author, via: 'github' })));
}
