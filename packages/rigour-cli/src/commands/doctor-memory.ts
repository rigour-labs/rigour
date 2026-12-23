/**
 * `rigour doctor`: where this repository's memory is, what a briefing can give of it, and whether the team's word still
 * arrives. A briefing says nothing when the team database is away, so this is where it shows.
 */
import path from 'path';
import chalk from 'chalk';
import { keptNotes, lastTeamFetch, lessonsPath, memoryFile, readLessons, repositoryTop } from '@rigour-labs/core';

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

export function printMemory(start: string): void {
    const cwd = repositoryTop(start) ?? start; // as a brief reads it
    const { approved, notes } = keptNotes(cwd);
    const lessons = readLessons(cwd);
    const own = notes.filter(note => note.scope === 'user').length;
    const states = (state: string) => lessons.filter(lesson => lesson.state === state).length;
    console.log(chalk.bold('Memory a brief can use'));
    line(`${count(notes.length - own, 'saved note')} for this repository, in every worktree of it`, path.resolve(memoryFile(cwd, 'repo')));
    if (own) line(`${count(own, 'saved note')} for all your repositories`, path.resolve(memoryFile(cwd, 'user')));
    line(`${count(states('verified'), 'lesson')}, ${count(states('rejected'), 'point')} settled against, ${count(states('candidate'), 'candidate')} waiting for a person`, path.resolve(lessonsPath(cwd)));
    line(`${count(approved.length, 'note')} approved by the team or by a person here`, 'the local database, filled by rigour team sync');
    const fetched = lastTeamFetch(cwd);
    if (fetched?.error) {
        console.log(chalk.yellow(`  ⚠ The team's knowledge could not be fetched at ${fetched.endedAt}: ${fetched.error}`));
        console.log(chalk.dim('      Briefs use what this machine received before. More: rigour team doctor'));
    } else if (fetched?.endedAt) line('the team\'s knowledge was fetched when a session last started', fetched.endedAt);
    console.log('');
}

function line(what: string, where: string): void {
    console.log(`  - ${what} ${chalk.dim(where)}`);
}
