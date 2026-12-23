/**
 * What this team knows, in one file, for a pull request's review on GitHub (docs/CI.md). The learn workflow, which runs
 * on the default branch and may read the team database, writes it; the review job, which must never hold the database's
 * password, reads it through RIGOUR_REVIEW_LESSONS.
 *
 * The team's decisions are folded in already, so the reader needs no cache of them. Names stay behind: a judge needs
 * what was decided and why, never who decided. Two
 * people stay two, since a lesson learned by recurrence rests on that. `own` leaves out what came from the team database: on a public
 * repository anyone signed in to GitHub can download the file, and only what its public pull requests taught belongs there.
 */
import fs from 'fs';
import path from 'path';
import { writeJsonAtomic } from '../utils/file-lock.js';
import { readLessons, ownLessons, type ReviewLesson } from './lessons.js';

export interface LessonExport { lessons: number; verified: number; own: boolean }

export function exportLessons(cwd: string, file: string, options: { own?: boolean } = {}): LessonExport {
    const known = options.own ? ownLessons(cwd).lessons.filter(l => !receivedFromTeam(l)) : readLessons(cwd);
    // Points dropped as one-offs are never served and tell a judge nothing; a habit is told to agents and never judged.
    const lessons = known.filter(l => l.state !== 'dropped' && !l.habit).map(nameless(new Map()));
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    writeJsonAtomic(path.resolve(file), { lessons });
    return { lessons: lessons.length, verified: lessons.filter(l => l.state === 'verified').length, own: !!options.own };
}

/**
 * A lesson this clone knows from the team database and took into its store so a decision here had somewhere to go. One
 * taken in before the store said so shows it by its points: a received one carries no author (team-decisions.ts).
 */
function receivedFromTeam(lesson: ReviewLesson): boolean {
    const points = lesson.evidence.filter(e => e.kind === 'point');
    return !!lesson.fromTeam || (points.length > 0 && points.every(e => !e.author));
}

/** Each person's login as a number, the same one throughout the file; a bot's own login names no one. */
function nameless(people: Map<string, string>): (lesson: ReviewLesson) => ReviewLesson {
    const as = (login: string) => {
        if (!login || /bot(\])?$/i.test(login)) return login;
        if (!people.has(login)) people.set(login, `person-${people.size + 1}`);
        return people.get(login)!;
    };
    // `order` stays: it says which of two decisions wins, and the reader has no received decisions to work it out from.
    return lesson => ({
        ...lesson, evidence: lesson.evidence.map(({ team: _team, ...e }) => ({ ...e, author: as(e.author), ...(e.prAuthor ? { prAuthor: as(e.prAuthor) } : {}) })),
    });
}
