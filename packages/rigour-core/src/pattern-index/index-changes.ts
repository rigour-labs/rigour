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

/** How much of the log an index holds already: what a build read itself, by time, and what was folded into it, by place. */
export type Held = Pick<PatternIndex, 'changesUntil' | 'folded'>;

/** Which log this is: the file and the time its first line is about, which stay as more is added. */
function nameOf(log: string): string {
    const first = START.exec(log.trimStart());
    return first ? `${first[2]} ${first[1]}` : log.slice(0, 160);
}

/** How far the log was read, for an index that takes in what it says: not past a last line that is still being written. */
export function readUpTo(log: string): PatternIndex['folded'] {
    const last = log.lastIndexOf('\n');
    return { log: nameOf(log), upTo: parsed(log.slice(last + 1)) ? log.length : Math.max(last, 0) };
}

/**
 * The changes in the log that an index does not hold yet, one to a file, the newest. By place and not by time where the
 * log was read before: of two edits at once, the one with the earlier time may be added last.
 */
export function changesIn(log: string, { changesUntil = '', folded }: Held): ChangeLine[] {
    const newest = new Map<string, ChangeLine>();
    const since = folded && folded.log === nameOf(log) ? folded.upTo : 0;
    for (const line of log.slice(since).split('\n').reverse()) {
        const start = START.exec(line);
        if (!start || start[2] < changesUntil || newest.has(JSON.parse(start[1]))) continue;
        const change = parsed(line); // cut short: an earlier line of the file, if there is one, stands
        if (change) newest.set(change.file, change);
    }
    return [...newest.values()];
}

function parsed(line: string): ChangeLine | undefined {
    try {
        return JSON.parse(line) as ChangeLine;
    } catch {
        return undefined;
    }
}

/** Removes the log once an index written whole holds all of it. One that grew meanwhile stays, for the next time. */
export function dropFolded(indexPath: string, held: Held): void {
    const file = changesPath(indexPath);
    try {
        const log = fs.readFileSync(file);
        const text = log.toString('utf8');
        const whole = readUpTo(text)?.upTo === text.length;
        if (whole && !changesIn(text, held).length && fs.statSync(file).size === log.length) fs.rmSync(file, { force: true });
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
