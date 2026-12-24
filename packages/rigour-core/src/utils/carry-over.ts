/**
 * Takes over what a worktree kept for itself before the repository kept it once (an earlier version's saved notes,
 * lessons, dismissals), so nothing is lost when Rigour is upgraded. The old copy is never changed or removed. An
 * earlier Rigour still running there may write to it again: it is looked at again whenever it was written since, and
 * only what changed in it is taken. Runs under the shared file's lock, so two processes at once take it over once.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { withFileLock, writeJsonAtomic } from './file-lock.js';
import { mergeStores, type Store } from './merge-stores.js';
import { assertOwnRepository } from './own-repository.js';

/** How far each old copy was taken over, in the shared git directory. */
const CARRIED_DIR = path.join('rigour', 'carried');
/** Once looked at, the old copies are not looked at again for this long: one process asks for the same file many times. */
const LOOK_AGAIN_MS = 10_000;

const looked = new Map<string, number>();

export interface OldCopies {
    /** The git directory every worktree shares. */
    common: string;
    /** The one copy now. */
    target: string;
    files: () => string[];
    /** False for a copy that is its own worktree's still (git tracks it there): it is left alone. */
    counts?: (file: string) => boolean;
    /** Entries that gave way to a newer one, to keep where they can still be read. */
    keepOlder?: (older: Array<{ id: string; entry: Record<string, unknown> }>, target: string) => void;
}

/** Best effort: a copy that cannot be taken over now stays where it is and is tried again. */
export function carryOver(cwd: string, copies: OldCopies): void {
    const now = Date.now();
    if (now - (looked.get(copies.target) ?? 0) < LOOK_AGAIN_MS) return;
    looked.set(copies.target, now);
    try {
        if (!copies.files().some(file => file !== copies.target && writtenSince(copies.common, file)) || !assertOwnRepository(cwd)) return;
        withFileLock(copies.target, path.basename(copies.target), () => {
            for (const file of copies.files()) if (file !== copies.target && writtenSince(copies.common, file)) takeOver(copies, file);
        });
    } catch (error) {
        if (process.env.RIGOUR_DEBUG) process.stderr.write(`[rigour debug] ${copies.target}: ${error instanceof Error ? error.message : String(error)}\n`);
    }
}

interface Mark { size: number; mtimeMs: number }

const markOf = (common: string, file: string) => path.join(common, CARRIED_DIR, createHash('sha256').update(file).digest('hex').slice(0, 16));

/** Whether an old copy was taken over before: a later write to it by an earlier Rigour is news, not something forgotten since. */
export const carriedBefore = (common: string, file: string): boolean => fs.existsSync(`${markOf(common, file)}.json`);

/** Whether an old copy is there and was written since it was last looked at. */
function writtenSince(common: string, file: string): boolean {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) return false;
    const mark = readStore(`${markOf(common, file)}.json`) as Partial<Mark>;
    return mark.size !== stat.size || mark.mtimeMs !== stat.mtimeMs;
}

function takeOver({ common, target, counts, keepOlder }: OldCopies, file: string): void {
    const mark = markOf(common, file);
    const { size, mtimeMs } = fs.statSync(file); // before it is read: a write in between is seen next time
    if (counts?.(file) ?? true) {
        const mine = readStore(file);
        const merged = mergeStores(path.basename(target), readWhole(target), mine, readStore(`${mark}.taken`));
        if (merged) {
            keepOlder?.(merged.older, target);
            writeJsonAtomic(target, merged.store);
        }
        fs.mkdirSync(path.dirname(mark), { recursive: true });
        writeJsonAtomic(`${mark}.taken`, mine);
    }
    fs.mkdirSync(path.dirname(mark), { recursive: true });
    writeJsonAtomic(`${mark}.json`, { size, mtimeMs } satisfies Mark);
}

/** The shared copy, which must never be written over because it could not be read just now: an earlier Rigour does not write it in one go. */
function readWhole(file: string): Store {
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as Store : {};
}

function readStore(file: string): Store {
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}
