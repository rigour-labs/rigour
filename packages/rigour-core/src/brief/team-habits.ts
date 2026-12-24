/**
 * The habits a person confirmed (habits/habit-lessons.ts), for the files at hand: an agent is told how the team does it
 * before it writes, with how many files do. Nothing checks them.
 */
import { habitsForFiles, type ToldHabit } from '../habits/habit-lessons.js';
import { lessonPrs } from '../review-learning/team-lessons.js';
import type { BriefingItem } from './briefing.js';

const idOf = (lesson: string): string => `habit:${lesson}`;

export function habitItems(cwd: string, files: string[], limit: number, given?: ReadonlySet<string>): BriefingItem[] {
    return habitsForFiles(cwd, files, limit, id => !!given?.has(idOf(id)))
        .map(({ lesson, seen }) => ({ kind: 'habit', text: lesson.text, cite: citeOf({ lesson, seen }), id: idOf(lesson.id) }));
}

function citeOf({ lesson, seen }: ToldHabit): string {
    const prs = lessonPrs(lesson);
    const shown = seen ? `, ${seen.follows} of ${seen.of} files here` : prs.length ? `, asked for in PR ${prs.map(pr => `#${pr}`).join(', ')}` : '';
    return `your team's habit${shown}`;
}
