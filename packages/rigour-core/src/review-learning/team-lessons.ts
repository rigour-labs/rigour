/**
 * The team's review lessons that apply to a change, for the reviewer (an
 * agent or a model) to check before the PR: "your team has asked for this
 * before".
 */
import path from 'path';
import { addedLines, parseDiff } from '../utils/diff.js';
import { dayOf } from './corrections.js';
import { filesNamed } from './lesson-reach.js';
import { matchLessons, raisedOnlyByBots, readLessons, type ChangeShape, type ReviewLesson } from './lessons.js';

export type LessonMode = 'verified' | 'all' | 'off';

/** Lessons a person verified reach the reviewer unless a team turns them off. */
export const DEFAULT_LESSON_MODE: LessonMode = 'verified';

/** The team's review lessons in play for this mode: none when off, verified ones by default. */
export function activeLessons(cwd: string, mode: LessonMode = DEFAULT_LESSON_MODE): ReviewLesson[] {
    if (mode === 'off') return [];
    return readLessons(cwd).filter(l => mode === 'all' ? !(l.state === 'candidate' && raisedOnlyByBots(l)) : l.state === 'verified');
}

/** Only explicit orders a person confirmed can hold work. */
export function lessonOrder(l: ReviewLesson): boolean {
    return !l.habit && l.state === 'verified' && (l.promotedBy === 'person' || l.promotedBy === 'correction')
        && !!(l.file || l.scope) && !l.text.includes('\n') && /\b(?:must|never|do not|always)\b/i.test(l.text.replace(/`[^`]*`/g, ''));
}

/** A habit the team confirmed is only ever told (habits/habit-lessons.ts): nothing that judges a change is given it. */
const judged = (cwd: string): ReviewLesson[] => readLessons(cwd).filter(l => !l.habit);

/** `standards`, `limit`, `perFile`: how many team standards and file lessons may come, and how many per file (a judge reading a whole pull request takes more than an agent's one question). */
export function lessonsForDiff(cwd: string, diff: string, mode: LessonMode = DEFAULT_LESSON_MODE, standards?: number, limit?: number, perFile?: number, excludePr?: number): ReviewLesson[] {
    if (mode === 'off') return [];
    const lessons = judged(cwd);
    if (lessons.length === 0) return [];
    return matchLessons(lessons, changeShape(diff), { includeCandidates: mode === 'all', ...(standards !== undefined ? { standards } : {}), ...(limit !== undefined ? { limit } : {}), ...(perFile !== undefined ? { perFile } : {}), ...(excludePr !== undefined ? { excludePr } : {}) });
}

/** The points this team rejected that a change touches: what the judges are told is settled. */
export function rejectedForDiff(cwd: string, diff: string): ReviewLesson[] {
    const rejected = judged(cwd).filter(l => l.state === 'rejected');
    if (rejected.length === 0) return [];
    const matched = new Set(matchLessons(rejected.map(l => ({ ...l, state: 'verified' as const })), changeShape(diff), { standards: 5 }).map(l => l.id));
    return rejected.filter(l => matched.has(l.id));
}

function changeShape(diff: string): ChangeShape {
    const files = Object.keys(parseDiff(diff));
    const byFile = new Map(files.map(file => [file, new Set<string>()]));
    const symbols = new Set<string>();
    for (const line of addedLines(diff)) {
        for (const symbol of line.text.match(/[A-Za-z_$][\w$]{3,}/g) ?? []) {
            symbols.add(symbol);
            byFile.get(line.file)?.add(symbol);
        }
    }
    return { files, symbols, byFile };
}

/** A lesson as a judge or agent sees it, in one place. */
export interface LessonView { file: string; text: string; prs: number[]; /** Whose correction of an agent's work it is, and when: `Pat's correction, Dec 23`. */ correction?: string; said?: string; scope?: ReviewLesson['scope']; /** The files a person named for it (lesson-reach.ts). */ files?: string; /** A habit of the team's: worth a mention, never a reason to hold a change. */ habit?: true }

/** The pull requests a lesson comes from. A correction made in a checkout has none (its evidence says 0). */
export const lessonPrs = (l: ReviewLesson): number[] => [...new Set(l.evidence.map(e => e.pr))].filter(pr => pr > 0);

/** Whose correction made it a lesson, and when; one kept before Rigour asked about them names no one. */
export function correctionOf(l: ReviewLesson): string | undefined {
    const made = l.evidence.findLast(e => e.kind === 'correction');
    return made && `${made.name ? `${made.name}'s` : 'a'} correction${made.at ? `, ${dayOf(made.at)}` : ''}`;
}

export function lessonView(l: ReviewLesson): LessonView {
    const said = l.evidence.find(e => e.said && e.said !== l.text)?.said;
    return { file: l.file, text: l.text, prs: lessonPrs(l), ...(correctionOf(l) ? { correction: correctionOf(l) } : {}), ...(said ? { said } : {}), ...(l.scope ? { scope: l.scope } : {}), ...(filesNamed(l) ? { files: filesNamed(l) } : {}), ...(l.habit ? { habit: true as const } : {}) };
}

/**
 * One line per lesson: where it applies, the rule, and, when a model wrote the rule from a person's
 * point, their own words, so anyone can see when the rule went beyond what was said. Only a lesson a person
 * made the repository's standard says "team standard"; one with no file reached this change by its words.
 */
export function describeLesson(l: LessonView): string {
    const where = l.habit ? 'how your team does it: ' : l.scope === 'repo' ? `team standard${l.file ? ` (learned on ${l.file})` : ''}: `
        : l.files ? `${l.files}: `
        : l.scope === 'folder' ? `${path.posix.dirname(l.file)}/ (every file): `
        : l.file ? `${l.file}: ` : '(no file): ';
    const said = l.said ? ` (in their words: "${l.said}")` : '';
    const prs = l.prs.length ? ` (acted on in PR ${l.prs.map(p => `#${p}`).join(', ')})` : l.correction ? ` (${l.correction})` : '';
    return `${where}${l.text}${said}${prs}`;
}

export function lessonsSection(lessons: ReviewLesson[]): string {
    if (lessons.length === 0) return '';
    const lines = lessons.map(l => `- ${describeLesson(lessonView(l))}`);
    return `TEAM LESSONS (this team asked for these in past reviews; check whether the change repeats any):\n${lines.join('\n')}`;
}
