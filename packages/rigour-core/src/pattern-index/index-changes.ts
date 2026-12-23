/**
 * What was read again since the index was last written whole (`patterns.changes.jsonl` beside `patterns.json`): a line
 * for each file, added at the end, so an edit costs what it changed and not what the repository holds. The last line of
 * a file is the one that counts. Two processes may add at once; a line cut short by a killed one is skipped, and the
 * file it was about is read again by the next refresh, which goes by file times.
 */
import fs from 'fs';
import path from 'path';
import type { IndexedFile, PatternEntry, PatternIndex, PatternIndexStats } from './types.js';

/** A file as it was read again: what it declares now, or nothing when it is no longer one the index holds. */
export interface FileChange {
    file: string;
    read?: { info: IndexedFile; patterns: PatternEntry[] };
}

interface ChangeLine extends FileChange { at: string }

const START = /^\{"file":("(?:[^"\\]|\\.)*"),"at":"([^"]*)"/;

/** A file kept beside the index, whatever the index is called (`rigour index --output`). */
export function besideIndex(indexPath: string, name: string): string {
    return `${indexPath.replace(/\.json$/, '')}.${name}`;
}

export const changesPath = (indexPath: string) => besideIndex(indexPath, 'changes.jsonl');

export function textOf(file: string): string {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return '';
    }
}

/** The first characters of a file; undefined when there is none. */
export function startOf(file: string): string | undefined {
    let fd: number | undefined;
    try {
        fd = fs.openSync(file, 'r');
        const start = Buffer.alloc(200);
        return start.toString('utf8', 0, fs.readSync(fd, start, 0, start.length, 0));
    } catch {
        return undefined;
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
    }
}

/** Adds the changes in one write. Each line starts on its own, whatever a killed process left before it. */
export function addChanges(indexPath: string, changes: FileChange[]): void {
    if (!changes.length) return;
    const at = new Date().toISOString();
    const lines = changes.map(({ file, read }) => `\n${JSON.stringify({ file, at, ...(read ? { read } : {}) })}`);
    fs.mkdirSync(path.dirname(indexPath), { recursive: true });
    fs.appendFileSync(changesPath(indexPath), lines.join(''));
}

/** The changes in the log's `text` made at `since` or later, one to a file, the newest. */
export function changesIn(text: string, since = ''): ChangeLine[] {
    const newest = new Map<string, ChangeLine>();
    for (const line of text.split('\n').reverse()) {
        const start = START.exec(line);
        if (!start || start[2] < since || newest.has(JSON.parse(start[1]))) continue;
        try {
            const change = JSON.parse(line) as ChangeLine;
            newest.set(change.file, change);
        } catch {
            // Cut short: an earlier line of the file, if there is one, stands.
        }
    }
    return [...newest.values()];
}

/** Removes the log once an index written whole holds all of it. One that grew meanwhile stays, for the next time. */
export function dropFolded(indexPath: string, until: string): void {
    const log = changesPath(indexPath);
    try {
        const held = fs.readFileSync(log);
        const newer = held.toString('utf8').split('\n').some(line => (START.exec(line)?.[2] ?? '') > until);
        if (!newer && fs.statSync(log).size === held.length) fs.rmSync(log, { force: true });
    } catch {
        // No log, or one another process has open: read again next time, to the same result.
    }
}

/** The order of a full build, which reads the files by name; the entries of one file stay as they are. */
export const byFile = <T>(fileOf: (item: T) => string) => (a: T, b: T): number => (fileOf(a) < fileOf(b) ? -1 : fileOf(a) > fileOf(b) ? 1 : 0);

/** `items` with those of the changed files replaced by what the files hold now, in the order of a full build. */
function replaced<T>(items: T[], fileOf: (item: T) => string, changes: FileChange[], now: (read: NonNullable<FileChange['read']>) => T[]): T[] {
    const changed = new Set(changes.map(c => c.file));
    const kept = items.filter(item => !changed.has(fileOf(item)));
    return [...kept, ...changes.flatMap(c => (c.read ? now(c.read) : []))].sort(byFile(fileOf));
}

/** The index with the changed files as they are now. */
export function applyChanges(index: PatternIndex, changes: FileChange[]): PatternIndex {
    const patterns = replaced(index.patterns, p => p.file, changes, read => read.patterns);
    const files = replaced(index.files, f => f.path, changes, read => [read.info]);
    return { ...index, patterns, files, stats: statsOf(patterns, files, index.stats?.indexDurationMs ?? 0) };
}

export function statsOf(patterns: PatternEntry[], files: IndexedFile[], durationMs: number): PatternIndexStats {
    const byType: Record<string, number> = {};
    for (const { type } of patterns) byType[type] = (byType[type] || 0) + 1;
    return { totalPatterns: patterns.length, totalFiles: files.length, byType: byType as PatternIndexStats['byType'], indexDurationMs: durationMs };
}
