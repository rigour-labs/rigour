/**
 * What this team holds a change to, for an agent that is about to review it with its own review command (`codex review`,
 * Claude Code's `/code-review`): the rules, the lessons, the settled points and the notes for the files the change
 * touches. The same sources as a task's briefing, matched against the change itself, worded as things to check.
 */
import { rulesForDiff } from '../review-learning/repo-rules.js';
import { describeLesson, lessonsForDiff, lessonView, rejectedForDiff, type LessonMode } from '../review-learning/team-lessons.js';
import { diffFromGit, diffOfCommits, GitDiffError, type DiffSource } from '../review/git-diff.js';
import { itemLines, lessonCite, ruleItem, servedInStudio, settledText, withinBudget, type Briefing, type BriefingItem } from './briefing.js';
import { approvedItems, keptNotes, noteItems } from './saved-notes.js';

/** The change a review is asked for, as its command names it. `under`: only this file or folder of it. */
export type ReviewedChange = (DiffSource | { mode: 'commits'; range: string }) & { under?: string };

const MAX_ITEMS = 20;
const MAX_CHARS = 5000;
const RULES = 10;
const LESSONS = 12;
const NOTES = 3;

const filesOf = (diff: string): string[] => [...diff.matchAll(/^diff --git a\/.+ b\/(.+)$/gm)].map(match => match[1]);

/** The parts of a diff that are about `under`: each file's part starts at its `diff --git` line. */
function onlyUnder(diff: string, under?: string): string {
    if (!under) return diff;
    const place = under.replace(/^\.\//, '').replace(/\/+$/, '');
    return diff.split(/^(?=diff --git )/m).filter(part => filesOf(part).some(file => file === place || file.startsWith(`${place}/`))).join('');
}

/** What there is to check the change for; undefined when it cannot be read or nothing applies. */
export function briefReview(cwd: string, change: ReviewedChange, input: { lessons?: LessonMode } = {}): string | undefined {
    let diff: string;
    try {
        diff = onlyUnder(change.mode === 'commits' ? diffOfCommits(cwd, change.range) : diffFromGit(cwd, change), change.under);
    } catch (error) {
        if (error instanceof GitDiffError) return undefined; // the review says itself what it could not find
        throw error;
    }
    const files = filesOf(diff);
    if (!files.length) return undefined;
    const mode = input.lessons ?? 'verified';
    const rules = rulesForDiff(cwd, diff, true, RULES, true);
    const lessons = lessonsForDiff(cwd, diff, mode, 5, LESSONS, 3).filter(l => l.state === 'verified' || mode === 'all');
    const kept = keptNotes(cwd, lessons.map(l => lessonView(l).text));
    const items: BriefingItem[] = [
        ...rules.filter(r => r.requirement).map(ruleItem),
        ...lessons.map(l => ({ kind: 'lesson' as const, text: describeLesson({ ...lessonView(l), prs: [], correction: undefined }), cite: lessonCite(l), id: `lesson:${l.id}` })),
        ...rejectedForDiff(cwd, diff).map(l => ({ kind: 'settled' as const, text: settledText(l), cite: lessonCite(l), id: `settled:${l.id}` })),
        ...approvedItems(kept, { files }, NOTES),
        ...rules.filter(r => !r.requirement).map(ruleItem),
        ...noteItems(kept, { files }, NOTES),
    ];
    const briefing: Briefing = { goal: '', files, items: withinBudget(items.slice(0, MAX_ITEMS), MAX_CHARS) };
    if (!briefing.items.length) return undefined;
    servedInStudio(cwd, briefing);
    const caution = briefing.items.some(item => item.kind === 'note') ? ' A [note] is what an earlier agent saved, not confirmed by a person.' : '';
    return [`Rigour, for this review: what this team holds the ${files.length === 1 ? 'changed file' : `${files.length} changed files`} to. Check the change against each point, and report a break with the place it comes from. Never raise a [settled] point.${caution}`, ...itemLines(briefing)].join('\n');
}
