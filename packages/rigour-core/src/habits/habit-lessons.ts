/**
 * A habit a person said yes to, kept among the team's lessons: every worktree reads it there, a team database carries
 * it, and a person takes it back where they take back any lesson. It differs in two ways. It is for the files a glob
 * names, and it is only ever told: no judge is given it and no stop asks about it (review-learning/team-lessons.ts).
 */
import { createHash } from 'crypto';
import { recordLessonDecision } from '../review-learning/counted-lessons.js';
import { lessonState, readLessons, updateLessons, type LessonEvidence, type ReviewLesson } from '../review-learning/lessons.js';
import type { Decision } from '../person/decisions.js';
import type { Question } from '../person/questions.js';
import { habitsFor } from './habits-for.js';
import { homeOf, knownHabits } from './known.js';
import type { CodeEvidence } from './types.js';

/** The lesson a habit becomes, on every machine of the team. */
export const habitLessonId = (key: string): string => createHash('sha256').update(`habit\u0000${key}`).digest('hex').slice(0, 12);

export type HabitLesson = ReviewLesson & { habit: NonNullable<ReviewLesson['habit']> };

export const isHabit = (lesson: ReviewLesson): lesson is HabitLesson => !!lesson.habit;

/** The habits the team confirmed, whatever the code does now. */
export const confirmedHabits = (lessons: ReviewLesson[]): HabitLesson[] => lessons.filter(isHabit).filter(l => l.state === 'verified');

/** What its question carries for a yes (look.ts). */
export interface HabitData { habit: NonNullable<ReviewLesson['habit']>; points: LessonEvidence[] }

/** A person's yes: the habit becomes a lesson of the team's. Undefined for a question that carries no habit. */
export function confirmHabit(cwd: string, question: Question, given: Pick<Decision, 'by' | 'via' | 'note'>): ReviewLesson | undefined {
    const { habit, points = [] } = (question.data ?? {}) as Partial<HabitData>;
    if (!habit) return undefined;
    const at = new Date().toISOString();
    const id = habitLessonId(question.key);
    const yes: LessonEvidence = { kind: 'accepted', pr: points[0]?.pr ?? 0, comment: `accepted-${at}`, author: given.by, detail: given.note ?? 'a habit of this team', at };
    return updateLessons(cwd, lessons => {
        const known = lessons.find(l => l.id === id);
        const lesson: ReviewLesson = known ?? { id, text: '', file: '', symbols: [], state: 'candidate', evidence: points, createdAt: at, updatedAt: at };
        lesson.evidence.push(yes);
        Object.assign(lesson, { text: question.proposal ?? question.ask, habit, updatedAt: at });
        Object.assign(lesson, lessonState(lesson));
        if (!known) lessons.push(lesson);
        recordLessonDecision(cwd, lesson, yes, { by: given.by, via: given.via });
        return lesson;
    });
}

/** What of a habit an agent reads: the lesson, and how many files do it, where that was counted here. */
export interface ToldHabit { lesson: HabitLesson; seen?: CodeEvidence }

/**
 * The confirmed habits for these files that still hold, the most useful first; of two about one thing, the one for the
 * narrower place. `told`: ids of lessons that need no telling again.
 */
export function habitsForFiles(cwd: string, files: string[], limit: number, told: (id: string) => boolean = () => false): ToldHabit[] {
    const confirmed = confirmedHabits(readLessons(cwd));
    if (!confirmed.length) return [];
    const { found, gone } = knownHabits(cwd);
    const seen = new Map(found.map((habit, i) => [habitLessonId(habit.key), { habit, i }]));
    const rank = (id: string) => seen.get(id)?.i ?? found.length;
    // One of a teammate's whose folder is not here is for no file (storage/team-review-decisions.ts).
    const here = confirmed.filter(l => l.habit.files && !gone.includes(l.id)).map(lesson => ({ key: lesson.id, about: lesson.habit.about, scope: lesson.habit.files, home: homeOf(seen.get(lesson.id)?.habit ?? { key: '', about: '', scope: '' }), lesson }));
    return habitsFor(here, files, Infinity).filter(h => !told(h.key)).sort((a, b) => rank(a.key) - rank(b.key)).slice(0, limit).map(({ lesson }) => {
        const habit = seen.get(lesson.id)?.habit;
        return { lesson, ...(habit?.source === 'code' ? { seen: habit.evidence } : {}) };
    });
}

/** Whether agents are still told a confirmed habit: not once most files here do it another way. */
export const habitHolds = (cwd: string, lesson: ReviewLesson): boolean => !knownHabits(cwd).gone.includes(lesson.id);
