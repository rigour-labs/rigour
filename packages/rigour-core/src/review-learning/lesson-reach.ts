/**
 * Which files a lesson reaches. A person sets it: the file it was learned on, that file's folder, every change, or the
 * files they name, a folder or a glob in one (`src/orders`, `src/orders/**\/*.ts`). What they name is on their decision
 * (`scoped` evidence, `files`) and nowhere else, so a reach counts exactly when the decision does (counted-lessons.ts).
 */
import fs from 'fs';
import path from 'path';
import micromatch from 'micromatch';
import { checkoutTop } from '../utils/local-state.js';
import type { ReviewLesson } from './lessons.js';

/** How far a lesson can reach. */
export type LessonReach = 'file' | 'folder' | 'repo' | { files: string };

const USAGE = 'file, folder or repo, or a folder or glob of this repository, like src/orders or "src/orders/**/*.ts"';
/** One folder, by its whole name, then the files in it (`*.ts`) or anywhere below it (`**`, `**\/*.ts`). */
const FILES_IN = /^(?:([^*]+?)\/)?(\*\*|(?:\*\*\/)?[^/*]*\*[^/]*)$/;

/** The folder a named reach is for ('' for the top of the repository) and the files in it. */
export function placeOfFiles(files: string): { folder: string; rest: string } | undefined {
    const [, folder = '', rest] = FILES_IN.exec(files) ?? [];
    return rest === undefined ? undefined : { folder, rest };
}

/** The reach a person asked for in so many words. Throws what is wrong with it. */
export function reachNamed(cwd: string, to: unknown): LessonReach {
    if (to === 'file' || to === 'folder' || to === 'repo') return to;
    if (typeof to !== 'string' || !to.trim()) throw new Error(`Say how far it reaches: ${USAGE}.`);
    const given = path.posix.normalize(to.trim().replace(/\\/g, '/')).replace(/\/$/, '');
    const place = given.includes('*') ? placeOfFiles(given) : { folder: given, rest: '**' };
    if (!place || given === '.' || given === '**') throw new Error(`"${to}" is not one: it is ${USAGE}.`);
    const outside = path.posix.isAbsolute(given) || /^[a-z]:/i.test(given) || given.split('/')[0] === '..';
    if (outside || !isFolder(path.join(checkoutTop(cwd) ?? cwd, place.folder))) throw new Error(`There is no folder "${place.folder}" in this repository. It is ${USAGE}.`);
    return { files: place.folder ? `${place.folder}/${place.rest}` : place.rest };
}

function isFolder(dir: string): boolean {
    return fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

/** The files a person named for it, by the last decision on its reach; undefined when they named none. '' matches no file: a teammate's folder this checkout does not have. */
export function filesNamed(lesson: ReviewLesson): string | undefined {
    if (lesson.scope !== 'folder') return undefined;
    const scoped = lesson.evidence.filter(e => e.kind === 'scoped');
    return scoped.reduce((a, b) => ((b.order ?? 0) >= (a.order ?? 0) ? b : a), scoped[0])?.files;
}

/** Whether a lesson reaches a file by where it is; one with no file and no reach is matched by its words instead (matchLessons). */
export function reachesFile(lesson: ReviewLesson, file: string): boolean {
    if (lesson.scope === 'repo') return true;
    const named = filesNamed(lesson);
    if (named === undefined) return lesson.file === file || (lesson.scope === 'folder' && !!lesson.file && file.startsWith(`${path.posix.dirname(lesson.file)}/`));
    const place = placeOfFiles(named);
    if (!place || (place.folder && !file.startsWith(`${place.folder}/`))) return false;
    // The folder is matched by its name, so one like `[id]` is not read as a pattern.
    return place.rest === '**' || micromatch.isMatch(place.folder ? file.slice(place.folder.length + 1) : file, place.rest, { dot: true });
}
