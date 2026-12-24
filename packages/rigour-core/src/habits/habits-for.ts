/** Which of a team's accepted habits an agent is told for the files it is about to change. */
import micromatch from 'micromatch';
import { holdsFolder } from './known.js';
import { compare } from './tally.js';
import type { Habit } from './types.js';

/** A few lines at most: a brief that lists every habit is read as none. */
const MAX_HABITS = 5;

/**
 * The habits that apply to these files, the most specific place first. Of two about one thing, a file is told only the
 * one for the narrower place: its package's file names, not the repository's. The module a habit says to import (`home`)
 * is not told to import itself.
 */
export function habitsFor<H extends Pick<Habit, 'key' | 'about' | 'scope'> & { home?: string }>(habits: H[], files: string[], limit = MAX_HABITS): H[] {
    const paths = files.map(file => file.replace(/\\/g, '/').replace(/^\.\//, ''));
    const ordered = [...habits].sort((a, b) => depthOf(b.scope) - depthOf(a.scope) || b.scope.length - a.scope.length || compare(a.key, b.key));
    const told = new Set<H>();
    for (const file of paths) {
        const about = new Set<string>();
        for (const habit of ordered) {
            if (about.has(habit.about) || (habit.home && holdsFolder(habit.home, file)) || !micromatch.isMatch(file, habit.scope, { dot: true })) continue;
            about.add(habit.about);
            told.add(habit);
        }
    }
    return ordered.filter(habit => told.has(habit)).slice(0, limit);
}

/** How many folders a scope names before its first wildcard. */
function depthOf(scope: string): number {
    const segments = scope.split('/');
    const wild = segments.findIndex(segment => /[*?{[]/.test(segment));
    return wild < 0 ? segments.length : wild;
}
