/**
 * What Rigour found of a team's habits when it last looked (look.ts), kept with the person's decisions outside the
 * repository: one record for all its worktrees. A briefing reads it to leave out a habit the code has moved on from.
 */
import { changePersonFile, readPersonFile } from '../person/person-dir.js';
import type { Habit } from './types.js';

const FILE = 'habits.json';

export interface KnownHabits {
    /** When a look last started, whether it ended or not. */
    startedAt?: string;
    /** The commit whose files were last read. */
    head?: string;
    /** Every habit found then, the most useful first. */
    found: Habit[];
    /** The confirmed habits, by their lesson's id, that most files no longer follow. */
    gone: string[];
    /** What a person said is no habit of theirs, in the words they were asked: a request worded alike is not asked about again. */
    refused: string[];
}

const usable = (read: unknown): KnownHabits | undefined => {
    const known = read as Partial<KnownHabits> | null;
    return Array.isArray(known?.found) && Array.isArray(known.gone) && Array.isArray(known.refused) ? known as KnownHabits : undefined;
};

export const knownHabits = (cwd: string): KnownHabits => readPersonFile(cwd, FILE, usable, { found: [], gone: [], refused: [] });

export const changeKnownHabits = <R>(cwd: string, change: (known: KnownHabits) => R): R => changePersonFile(cwd, FILE, () => knownHabits(cwd), change);

/** A habit of the code is one way of doing one thing (`stem`) in one folder; undefined for one people asked for. */
export function placeOf(habit: Pick<Habit, 'key' | 'scope'>): { stem: string; folder: string } | undefined {
    if (!habit.key.startsWith('code:')) return undefined;
    const folder = folderOfScope(habit.scope);
    return { stem: habit.key.slice(0, -1 - (folder || '.').length), folder };
}

/** The project's own module an `own-` habit is to use, or the folder of a family of them: no file there can import itself. */
export function homeOf(habit: Pick<Habit, 'key' | 'about' | 'scope'>): string | undefined {
    const stem = habit.about.startsWith('own-') ? placeOf(habit)?.stem : undefined;
    return stem?.slice(`code:${habit.about}=`.length);
}

/** The folder a habit's glob is for: `apps/web` of `apps/web/**\/*.ts`, '' for the whole repository. */
export const folderOfScope = (scope: string): string => (scope.startsWith('**/') ? '' : scope.slice(0, Math.max(0, scope.indexOf('/**/'))));

/** Whether one folder is the other, or holds it. */
export const holdsFolder = (outer: string, inner: string): boolean => !outer || inner === outer || inner.startsWith(`${outer}/`);
