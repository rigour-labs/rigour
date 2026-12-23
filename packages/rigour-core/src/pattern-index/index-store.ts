/**
 * The pattern index on disk. `patterns.json` holds every file and entry as of the last time it was written whole; beside
 * it are what was read again since (index-changes.ts), the vectors (vectors.ts) and what an edit is compared with
 * (lookup.ts). Only the first two say what the code is: the vectors can be made again, and the lookup is made from them.
 *
 * Every file but the log is written whole or not at all, and each step leaves an index that can be read: a process
 * killed between two of them, or two processes writing at once, at worst lose a change a refresh reads again.
 */
import { randomUUID } from 'crypto';
import fs from 'fs';
import { localStatePath } from '../utils/local-state.js';
import { writeWhole } from '../utils/write-whole.js';
import { applyChanges, changesIn, changesPath, dropFolded, startOf, textOf } from './index-changes.js';
import { knownInIndex, lookupPath, readLookup, saveLookup, type KnownForEdit } from './lookup.js';
import type { PatternIndex } from './types.js';
import { saveVectors, withVectors } from './vectors.js';

/** Raised when an index of an earlier version no longer says what this one does: such an index is built again (isCurrentIndex). */
export const INDEX_VERSION = '2.1.0';
/** How much may be read again before the index is written whole: reading the log costs a few milliseconds up to here. */
const FOLD_BYTES = 1024 * 1024;

/** Whether an index was written by this version's rules: one that was not lacks files, methods and body hashes. */
export function isCurrentIndex(index: Pick<PatternIndex, 'version'>): boolean {
    return index.version === INDEX_VERSION;
}

export function getDefaultIndexPath(rootDir: string): string {
    return localStatePath(rootDir, 'patterns.json');
}

const HEAD = /^\s*\{\s*"version"\s*:\s*"([^"]*)"(?:\s*,\s*"id"\s*:\s*"([^"]*)")?/;

/** Which version wrote the index, and which index it is, without reading the rest; undefined when there is none. */
export function indexHead(indexPath: string): { version: string; id?: string } | undefined {
    const start = startOf(indexPath);
    if (start === undefined) return undefined;
    const [, version = '', id] = HEAD.exec(start) ?? [];
    return { version, ...(id ? { id } : {}) };
}

/** The index as it stands, with what was read again since it was written, and without its vectors; undefined when there is none to read. */
export function readIndex(indexPath: string): PatternIndex | undefined {
    // The log first: one folded meanwhile is in the index read after it, and says so.
    const log = textOf(changesPath(indexPath));
    let kept: PatternIndex;
    try {
        kept = JSON.parse(textOf(indexPath)) as PatternIndex;
    } catch {
        return undefined;
    }
    const changes = isCurrentIndex(kept) ? changesIn(log, kept.changesUntil) : [];
    if (!changes.length) return kept;
    const until = changes.map(c => c.at).reduce((a, b) => (a > b ? a : b));
    return { ...applyChanges(kept, changes), lastUpdated: until, changesUntil: until };
}

/** What an edit is compared with: from the small file made for it, or out of the whole index when that is not there. */
export function readKnownCode(indexPath: string): KnownForEdit | undefined {
    const head = indexHead(indexPath);
    if (!head) return undefined;
    const found = head.id ? readLookup(indexPath, head.id) : undefined;
    if (found) return found;
    const index = readIndex(indexPath);
    return Array.isArray(index?.patterns) ? knownInIndex(index) : undefined;
}

/** What tells one state of the index from the next, for a reader that keeps it. */
export function indexStamp(indexPath: string): string {
    const stamp = (file: string) => {
        const stat = fs.statSync(file, { throwIfNoEntry: false });
        return stat ? `${stat.mtimeMs}:${stat.size}` : '';
    };
    return `${stamp(indexPath)} ${stamp(changesPath(indexPath))}`;
}

/** Whether the index is due to be written whole: much was read again, or its lookup is not the one made from it. */
export function foldIsDue(indexPath: string): boolean {
    if ((fs.statSync(changesPath(indexPath), { throwIfNoEntry: false })?.size ?? 0) > FOLD_BYTES) return true;
    return !startOf(lookupPath(indexPath))?.startsWith(`{"of":"${indexHead(indexPath)?.id}"`);
}

/** Whether the index names the file, by its path from the root: read as text, since only this is asked. */
export function holdsFile(indexPath: string, file: string): boolean {
    const name = JSON.stringify(file);
    return textOf(changesPath(indexPath)).includes(`\n{"file":${name},`) || textOf(lookupPath(indexPath)).includes(name);
}

export async function savePatternIndex(index: PatternIndex, outputPath: string): Promise<void> {
    saveVectors(index, outputPath);
    const { version, id: _replaced, ...rest } = index;
    const kept: PatternIndex = { version, id: randomUUID(), ...rest, patterns: index.patterns.map(({ embedding: _kept, ...p }) => p) };
    writeWhole(outputPath, JSON.stringify(kept));
    saveLookup(kept, outputPath);
    dropFolded(outputPath, kept.changesUntil ?? '');
}

/** The index as it stands, with its vectors; null when there is none to read. */
export async function loadPatternIndex(indexPath: string): Promise<PatternIndex | null> {
    const index = readIndex(indexPath);
    if (!index) return null;
    return Array.isArray(index.patterns) ? withVectors(index, indexPath) : index;
}
