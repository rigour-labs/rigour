/**
 * The import graph kept on disk (import-graph.json in the checkout's local state, utils/local-state.ts) for the
 * repository state it was read at, so each new hook process need not read it again. Paths are kept relative to the
 * repository; a graph past its size bound is not kept. A read that failed is remembered for that state instead, so later edits say so at once rather than each pay
 * for the read again; that record is never read as a graph. A read git ran out of time for is tried again after a
 * minute, then twice as long on each repeat (up to ten); a hard failure (git failing, a graph too large or that cannot
 * be written) after ten minutes. Where the local state cannot be written, the record is kept in the user's `.rigour`,
 * and read only while that is still so; those records are pruned after a week.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { rigourHome } from '../../utils/user-state.js';
import type { ImportGraph } from './git-imports.js';
import { pathKey } from './path-key.js';
import type { RepositoryKey } from './git-run.js';
import { assertOwnRepository } from '../../utils/profile.js';
import { localStateDir, localStatePath } from '../../utils/local-state.js';

const STORE = 'import-graph.json';
const MAX_BYTES = 32 * 1024 * 1024;
const VERSION = 4;
const FIRST_RETRY_MS = 60 * 1000;
const LAST_RETRY_MS = 10 * 60 * 1000;
const FALLBACK_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
const TOO_LARGE = 'importers not searched: the import graph is too large to keep';
const NOT_KEPT = 'importers not searched: the import graph could not be kept';

interface Identity { version: number; top: string; state: string }
interface StoredGraph extends Identity { files: string[]; imports: [string, string][]; writes: string[]; dirty: string[] }
interface StoredFailure extends Identity { failed: string; transient: boolean; repeats: number; until: number }

/** What is kept for exactly this state, read once: the graph and the files that differed from it, or a failure not yet due a retry. */
export interface Kept { graph?: ImportGraph; dirty?: string[]; failed?: string }

export function readKept(cwd: string, key: RepositoryKey, now = Date.now()): Kept {
    const local = readStore(localStatePath(cwd, STORE));
    const stored = local && sameState(local, key) ? local : !writable(cwd) ? readStore(fallback(key)) : undefined;
    if (!stored || !sameState(stored, key)) return {};
    if (isGraph(stored)) {
        const absolute = (file: string) => pathKey(path.resolve(cwd, file));
        return { graph: { files: stored.files.map(absolute), imports: stored.imports.map(([file, specifier]) => [absolute(file), specifier]), writes: stored.writes.map(absolute) }, dirty: stored.dirty };
    }
    return isFailure(stored) && now < stored.until ? { failed: retryNote(stored, now) } : {};
}

/** Keeps the graph for this state; when it cannot be kept, remembers that instead. */
export function storeGraph(cwd: string, key: RepositoryKey, graph: ImportGraph, dirty: string[]): void {
    if (!assertOwnRepository(cwd)) return;
    const relative = (file: string) => path.relative(cwd, file).split(path.sep).join('/');
    const stored: StoredGraph = { ...identity(key), files: graph.files.map(relative), imports: graph.imports.map(([file, specifier]) => [relative(file), specifier]), writes: graph.writes.map(relative), dirty };
    const text = JSON.stringify(stored);
    if (Buffer.byteLength(text) > MAX_BYTES) rememberFailure(cwd, key, TOO_LARGE, false);
    else if (writeStore(localStatePath(cwd, STORE), text)) fs.rmSync(fallback(key), { force: true });
    else rememberFailure(cwd, key, NOT_KEPT, false);
}

/**
 * Remembers that reading the graph failed for this state, and returns what to say: the reason, when it is tried again,
 * and how to judge now. A repeated time-out waits twice as long as the last.
 */
export function rememberFailure(cwd: string, key: RepositoryKey, reason: string, transient: boolean, now = Date.now()): string {
    if (!assertOwnRepository(cwd)) return reason;
    const last = readStore(localStatePath(cwd, STORE)) ?? readStore(fallback(key));
    const repeats = transient && last && sameState(last, key) && isFailure(last) && last.transient ? last.repeats + 1 : 0;
    const wait = transient ? Math.min(FIRST_RETRY_MS * 2 ** repeats, LAST_RETRY_MS) : LAST_RETRY_MS;
    const record: StoredFailure = { ...identity(key), failed: reason, transient, repeats, until: now + wait };
    const text = JSON.stringify(record);
    if (writeStore(localStatePath(cwd, STORE), text)) fs.rmSync(fallback(key), { force: true });
    else keepFallback(key, text, now);
    return retryNote(record, now);
}

function retryNote(record: StoredFailure, now: number): string {
    return `${record.failed}; tried again in ${Math.max(1, Math.ceil((record.until - now) / 1000))} s, or run \`rigour check\` to judge now`;
}

function identity(key: RepositoryKey): Identity {
    return { version: VERSION, top: key.top, state: key.state };
}

function sameState(stored: Identity, key: RepositoryKey): boolean {
    return stored.version === VERSION && stored.top === key.top && stored.state === key.state;
}

/** Whether the checkout's local state folder can be written now (or made in the nearest folder that exists). */
function writable(cwd: string): boolean {
    for (let dir = localStateDir(cwd); ; dir = path.dirname(dir)) {
        try {
            fs.accessSync(dir, fs.constants.W_OK);
            return true;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(dir) === dir) return false;
        }
    }
}

/** One file per repository (and place in it) in the user's `.rigour`. */
function fallback(key: RepositoryKey): string {
    const name = crypto.createHash('sha256').update(`${key.top}\u0000${key.prefix}`).digest('hex').slice(0, 16);
    return path.join(rigourHome(), '.rigour', 'import-graphs', `${name}.json`);
}

/** Writes the user's record, and drops records there older than a week. */
function keepFallback(key: RepositoryKey, text: string, now: number): void {
    const file = fallback(key);
    if (!writeStore(file, text)) return;
    for (const name of fs.readdirSync(path.dirname(file))) {
        const other = path.join(path.dirname(file), name);
        const modified = statOf(other)?.mtimeMs;
        if (modified !== undefined && now - modified > FALLBACK_KEPT_MS) fs.rmSync(other, { force: true });
    }
}

/** A file's stat; undefined when it went away meanwhile (another process pruning too). */
function statOf(file: string): fs.Stats | undefined {
    try {
        return fs.statSync(file);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code) return undefined;
        throw error;
    }
}

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string');

function isGraph(stored: Identity): stored is StoredGraph {
    const graph = stored as Partial<StoredGraph>;
    return strings(graph.files) && strings(graph.dirty) && strings(graph.writes) && Array.isArray(graph.imports) && graph.imports.every(edge => strings(edge) && edge.length === 2);
}

function isFailure(stored: Identity): stored is StoredFailure {
    const failure = stored as Partial<StoredFailure>;
    return typeof failure.failed === 'string' && typeof failure.until === 'number' && typeof failure.repeats === 'number' && typeof failure.transient === 'boolean';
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
