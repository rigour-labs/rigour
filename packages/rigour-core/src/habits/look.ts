/**
 * Looks for a team's habits behind everyone's back, and puts them to the person, a few at a time. A look reads every
 * code file of the repository, so it runs in a process of its own, once a day at most, and reads them only when enough
 * of them changed since the last. No more than three habits wait for an answer at once; the next comes as one is
 * answered. A no is never asked again, and a question goes when what it asks about is no longer so.
 */
import { decidedKeys } from '../person/decisions.js';
import { askPerson, openQuestions, withdrawQuestion, type NewQuestion, type Question } from '../person/questions.js';
import type { Given } from '../person/answer.js';
import { gitText } from '../review-learning/made-here.js';
import { readLessons, type LessonEvidence, type ReviewLesson } from '../review-learning/lessons.js';
import { isCi } from '../utils/ci.js';
import { commonGitDir } from '../utils/local-state.js';
import { assertOwnRepository } from '../utils/profile.js';
import { codeHabits } from './code-habits.js';
import { confirmedHabits, confirmHabit, habitLessonId, isHabit, type HabitData, type HabitLesson } from './habit-lessons.js';
import { changeKnownHabits, folderOfScope, holdsFolder, knownHabits, placeOf } from './known.js';
import { asksOf, repeatedAsks } from './repeated-asks.js';
import type { AskEvidence, Habit } from './types.js';

const LOOK_AGAIN_MS = 24 * 60 * 60_000;
/** A habit takes twenty files, nine in ten alike: fewer changed files than this seldom make or end one. */
const ENOUGH_CHANGED = 10;
/** Questions about habits that wait at once: a list of twenty is answered by nobody. */
const MAX_OPEN = 3;
const ASKS_SHOWN = 5;
const SAID_MAX = 160;

/** Whether a look is due, marking it as started: not in CI, where nobody answers, and not in another profile's repository. */
export function beginHabitsLook(cwd: string, now = Date.now()): boolean {
    const due = ({ startedAt }: { startedAt?: string }) => !(now - Date.parse(startedAt ?? '') < LOOK_AGAIN_MS);
    if (isCi(undefined) || !commonGitDir(cwd) || !due(knownHabits(cwd)) || !assertOwnRepository(cwd)) return false;
    return changeKnownHabits(cwd, known => {
        if (!due(known)) return false; // another session was first
        known.startedAt = new Date(now).toISOString();
        return true;
    });
}

function enoughChanged(cwd: string, since: string | undefined, head: string): boolean {
    if (!since) return true;
    const changed = gitText(cwd, ['diff', '--name-only', '-z', since, head]);
    return changed === undefined || changed.split('\0').filter(Boolean).length >= ENOUGH_CHANGED; // undefined: that commit is gone
}

/** Whether a habit found now is this confirmed one, for its place or one that holds it. */
function stillHolds(found: Habit, confirmed: HabitLesson): boolean {
    const place = placeOf(found);
    const folder = folderOfScope(confirmed.habit.files);
    return !!place && holdsFolder(place.folder, folder) && habitLessonId(`${place.stem}@${folder || '.'}`) === confirmed.id;
}

/** The look itself: finds the habits, notes the confirmed ones that ended, and brings the questions up to date. */
export function lookForHabits(cwd: string): void {
    const before = knownHabits(cwd);
    const lessons = readLessons(cwd);
    const confirmed = confirmedHabits(lessons);
    const ids = new Set(confirmed.map(l => l.id));
    const head = gitText(cwd, ['rev-parse', '--verify', '-q', 'HEAD'])?.trim();
    const read = !!head && enoughChanged(cwd, before.head, head);
    const code = read ? codeHabits(cwd, key => ids.has(habitLessonId(key))) : before.found.filter(h => h.source === 'code');
    const { asks, settled } = asksOf(lessons.filter(l => !isHabit(l)));
    const asked = repeatedAsks(asks, [...settled, ...before.refused, ...lessons.filter(isHabit).map(l => l.text)]);
    changeKnownHabits(cwd, known => {
        known.found = byUse([...asked, ...code]);
        if (!read) return;
        known.head = head;
        known.gone = confirmed.filter(l => l.habit.code && !code.some(h => stillHolds(h, l))).map(l => l.id);
    });
    bringUpToDate(cwd, lessons);
    askAboutHabits(cwd, lessons);
}

/** What no neighbouring file's name shows an agent: the error to throw, the file that must come with this one. */
const UNSEEN = /^(?:thrown-errors|py-raises|go-error-wrap|java-injection|pair-|licence-header)/;

/** What an agent would otherwise get wrong most: what people had to ask for, then the project's own way to things, then what it cannot see, then names and style, how tests are written last. */
function kindOf(habit: Habit): number {
    if (habit.source !== 'code') return 0;
    if (habit.about.startsWith('own-')) return 1;
    if (UNSEEN.test(habit.about)) return 2;
    return /-test-/.test(habit.about) ? 4 : 3;
}

/** The most useful first; in one kind, what came up most often or most files do. */
function byUse(habits: Habit[]): Habit[] {
    const often = (h: Habit) => (h.source === 'code' ? h.evidence.follows : h.evidence.times + h.evidence.people);
    return [...habits].sort((a, b) => kindOf(a) - kindOf(b) || often(b) - often(a));
}

/** Whether nobody needs to be asked: a person answered it here, a teammate did, or either did for a place around or inside this one. */
function answered(cwd: string, lessons: ReviewLesson[]): (habit: Habit) => boolean {
    const { gone } = knownHabits(cwd);
    const [yes, no] = [decidedKeys(cwd, 'habit'), decidedKeys(cwd, 'habit', 'no')];
    const team = new Set(lessons.filter(isHabit).map(l => l.id));
    const standing = [...no, ...[...yes].filter(key => !gone.includes(habitLessonId(key)))];
    return habit => {
        const place = placeOf(habit);
        const nested = (key: string) => {
            const folder = place && key.startsWith(`${place.stem}@`) ? key.slice(place.stem.length + 1).replace(/^\.$/, '') : undefined;
            return folder !== undefined && !!place && (holdsFolder(folder, place.folder) || holdsFolder(place.folder, folder));
        };
        return yes.has(habit.key) || no.has(habit.key) || team.has(habitLessonId(habit.key)) || standing.some(nested);
    };
}

const openHabits = (cwd: string): Question[] => openQuestions(cwd).filter(q => q.kind === 'habit');

/** The open questions with today's counts; one that is no habit any more, or was answered elsewhere, goes. */
function bringUpToDate(cwd: string, lessons: ReviewLesson[]): void {
    const found = new Map(knownHabits(cwd).found.map(h => [h.key, h]));
    const settled = answered(cwd, lessons);
    for (const { key } of openHabits(cwd)) {
        const habit = found.get(key);
        if (habit && !settled(habit)) askPerson(cwd, questionOf(habit));
        else withdrawQuestion(cwd, 'habit', key);
    }
}

/** Asks about the next habits, up to three open at once. */
export function askAboutHabits(cwd: string, lessons: ReviewLesson[] = readLessons(cwd)): void {
    const open = new Set(openHabits(cwd).map(q => q.key));
    const settled = answered(cwd, lessons);
    for (const habit of knownHabits(cwd).found) {
        if (open.size >= MAX_OPEN) return;
        if (!open.has(habit.key) && !settled(habit) && askPerson(cwd, questionOf(habit))) open.add(habit.key);
    }
}

const inShort = (text: string): string => (text.length > SAID_MAX ? `${text.slice(0, SAID_MAX)}…` : text);

function questionOf(habit: Habit): NewQuestion {
    const evidence = habit.source === 'code'
        ? [...habit.evidence.examples.map(file => `Does: ${file}`), ...habit.evidence.exceptions.map(file => `Does not: ${file}`)]
        : habit.evidence.asks.slice(0, ASKS_SHOWN).map(ask => [ask.pr ? `#${ask.pr}` : '', ask.author, ask.file ?? ''].filter(Boolean).join(', ') + `: "${inShort(ask.text.replace(/\s+/g, ' ').trim())}"`);
    const data: HabitData = { habit: { about: habit.about, files: habit.scope, ...(habit.source === 'code' ? { code: true } : {}) }, points: habit.source === 'reviews' ? pointsOf(habit.evidence) : [] };
    return { kind: 'habit', key: habit.key, ask: habit.question, evidence, proposal: habit.text, data: { ...data } };
}

/** The review comments it came up in, as a lesson keeps them: where a briefing says it was learned. */
function pointsOf({ asks }: AskEvidence): LessonEvidence[] {
    return asks.flatMap(({ pr, comment, author, text }): LessonEvidence[] => (pr && comment ? [{ kind: 'point', pr, comment, author, source: 'person', text }] : []));
}

/** A person's answer about a habit (person/answer.ts). */
export function habitAnswered(cwd: string, question: Question, given: Given): string | undefined {
    if (given.answer === 'yes') {
        const lesson = confirmHabit(cwd, question, given);
        return lesson && `Agents are told from now on, before they write files it is for: ${lesson.text}`;
    }
    if (question.key.startsWith('asked:') && question.proposal) changeKnownHabits(cwd, known => { known.refused.push(question.proposal!); });
    return 'No agent is told, and you are not asked about it again.';
}
