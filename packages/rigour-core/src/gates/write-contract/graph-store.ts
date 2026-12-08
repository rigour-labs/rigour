/**
 * The import graph kept on disk (`.rigour/import-graph.json`) for the repository state it was read at, so each new
 * hook process need not read it again. Paths are kept relative to the repository; a file past its size bound is not
 * kept. Keeping it is only a saving: a file that cannot be read or written is read again from git next time.
 */
import fs from 'fs';
import path from 'path';
import type { ImportGraph } from './git-imports.js';
import type { RepositoryKey } from './git-run.js';

const STORE = path.join('.rigour', 'import-graph.json');
const MAX_BYTES = 32 * 1024 * 1024;
const VERSION = 1;

interface Stored { version: number; top: string; state: string; files: string[]; imports: [string, string][]; dirty: string[] }

/** The graph kept for exactly this state, and the files that differed from it when it was read. */
export function readStoredGraph(cwd: string, key: RepositoryKey): { graph: ImportGraph; dirty: string[] } | undefined {
    const stored = readStore(path.join(cwd, STORE));
    if (!stored || stored.version !== VERSION || stored.top !== key.top || stored.state !== key.state) return undefined;
    const absolute = (file: string) => path.resolve(cwd, file);
    return { graph: { files: stored.files.map(absolute), imports: stored.imports.map(([file, specifier]) => [absolute(file), specifier]) }, dirty: stored.dirty };
}

/** Keeps the graph for this state (written whole, then moved into place, so a reader never sees half of it). */
export function storeGraph(cwd: string, key: RepositoryKey, graph: ImportGraph, dirty: string[]): void {
    const relative = (file: string) => path.relative(cwd, file).split(path.sep).join('/');
    const stored: Stored = { version: VERSION, ...key, files: graph.files.map(relative), imports: graph.imports.map(([file, specifier]) => [relative(file), specifier]), dirty };
    const text = JSON.stringify(stored);
    const target = path.join(cwd, STORE);
    if (text.length > MAX_BYTES) return removeStore(target);
    const temporary = `${target}.${process.pid}.tmp`;
    try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(temporary, text);
        fs.renameSync(temporary, target);
    } catch (error) {
        if (!(error as NodeJS.ErrnoException).code) throw error;
        removeStore(temporary);
    }
}

function readStore(file: string): Stored | undefined {
    try {
        if (fs.statSync(file).size > MAX_BYTES) return undefined;
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Stored;
        return Array.isArray(parsed?.files) && Array.isArray(parsed.imports) && Array.isArray(parsed.dirty) ? parsed : undefined;
    } catch (error) {
        if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code) return undefined;
        throw error;
    }
}

function removeStore(file: string): void {
    fs.rmSync(file, { force: true });
}
