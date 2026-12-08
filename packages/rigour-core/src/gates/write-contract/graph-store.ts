/**
 * The import graph kept on disk (`.rigour/import-graph.json`) for the repository state it was read at, so each new
 * hook process need not read it again. Paths are kept relative to the repository; a graph past its size bound is not
 * kept. A read that failed (git out of time or failing, a graph too large or that cannot be written) is remembered
 * for that state instead, for a while, so later edits say so at once rather than each pay for the read again; that
 * record is never read as a graph. Where the repository's `.rigour` cannot be written, it is kept in the user's.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { rigourHome } from '../../utils/user-state.js';
import type { ImportGraph } from './git-imports.js';
import type { RepositoryKey } from './git-run.js';

const STORE = path.join('.rigour', 'import-graph.json');
const MAX_BYTES = 32 * 1024 * 1024;
const VERSION = 2;
/** How long a failed read is remembered before the next edit tries again (a new commit tries at once). */
const RETRY_MS = 10 * 60 * 1000;
const TOO_LARGE = 'importers not searched: the import graph is too large to keep';
const NOT_KEPT = 'importers not searched: the import graph could not be kept';

interface Identity { version: number; top: string; state: string }
interface StoredGraph extends Identity { files: string[]; imports: [string, string][]; dirty: string[] }
interface StoredFailure extends Identity { failed: string; at: number }

/** The graph kept for exactly this state, and the files that differed from it when it was read. */
export function readStoredGraph(cwd: string, key: RepositoryKey): { graph: ImportGraph; dirty: string[] } | undefined {
    const stored = readStore(path.join(cwd, STORE));
    if (!stored || !sameState(stored, key) || !isGraph(stored)) return undefined;
    const absolute = (file: string) => path.resolve(cwd, file);
    return { graph: { files: stored.files.map(absolute), imports: stored.imports.map(([file, specifier]) => [absolute(file), specifier]) }, dirty: stored.dirty };
}

/** Keeps the graph for this state; when it cannot be kept, remembers that instead and says why. */
export function storeGraph(cwd: string, key: RepositoryKey, graph: ImportGraph, dirty: string[]): string | undefined {
    const relative = (file: string) => path.relative(cwd, file).split(path.sep).join('/');
    const stored: StoredGraph = { ...identity(key), files: graph.files.map(relative), imports: graph.imports.map(([file, specifier]) => [relative(file), specifier]), dirty };
    const text = JSON.stringify(stored);
    const reason = Buffer.byteLength(text) > MAX_BYTES ? TOO_LARGE : writeStore(path.join(cwd, STORE), text) ? undefined : NOT_KEPT;
    if (reason) rememberFailure(cwd, key, reason);
    return reason;
}

/** Remembers that reading the graph failed for this state, where the repository's `.rigour` is writable, else in the user's. */
export function rememberFailure(cwd: string, key: RepositoryKey, reason: string): void {
    const text = JSON.stringify({ ...identity(key), failed: reason, at: Date.now() } satisfies StoredFailure);
    if (!writeStore(path.join(cwd, STORE), text)) writeStore(fallback(key), text);
}

/** Why reading the graph failed for this state, when that was recently enough not to try again yet. */
export function recalledFailure(cwd: string, key: RepositoryKey, now = Date.now()): string | undefined {
    for (const file of [path.join(cwd, STORE), fallback(key)]) {
        const stored = readStore(file);
        if (stored && sameState(stored, key) && isFailure(stored) && now - stored.at < RETRY_MS) return stored.failed;
    }
    return undefined;
}

function identity(key: RepositoryKey): Identity {
    return { version: VERSION, top: key.top, state: key.state };
}

function sameState(stored: Identity, key: RepositoryKey): boolean {
    return stored.version === VERSION && stored.top === key.top && stored.state === key.state;
}

/** One file per repository (and place in it) in the user's `.rigour`. */
function fallback(key: RepositoryKey): string {
    const name = crypto.createHash('sha256').update(`${key.top}\u0000${key.prefix}`).digest('hex').slice(0, 16);
    return path.join(rigourHome(), '.rigour', 'import-graphs', `${name}.json`);
}

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string');

function isGraph(stored: Identity): stored is StoredGraph {
    const graph = stored as Partial<StoredGraph>;
    return strings(graph.files) && strings(graph.dirty) && Array.isArray(graph.imports) && graph.imports.every(edge => strings(edge) && edge.length === 2);
}

function isFailure(stored: Identity): stored is StoredFailure {
    const failure = stored as Partial<StoredFailure>;
    return typeof failure.failed === 'string' && typeof failure.at === 'number';
}

/** The file's record, or undefined when it is missing, past the bound or not a record (a bad file is as good as none). */
function readStore(file: string): Identity | undefined {
    try {
        if (fs.statSync(file).size > MAX_BYTES) return undefined;
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Identity> | null;
        return parsed && typeof parsed === 'object' && typeof parsed.top === 'string' && typeof parsed.state === 'string' ? parsed as Identity : undefined;
    } catch (error) {
        if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code) return undefined;
        throw error;
    }
}

/** Written whole, then moved into place, so a reader never sees half of it; false when it cannot be written. */
function writeStore(target: string, text: string): boolean {
    const temporary = `${target}.${process.pid}.tmp`;
    try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(temporary, text);
        fs.renameSync(temporary, target);
        return true;
    } catch (error) {
        if (!(error as NodeJS.ErrnoException).code) throw error;
        fs.rmSync(temporary, { force: true });
        return false;
    }
}
