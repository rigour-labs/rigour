/**
 * A repository's import graph from git, for a process that judges one file and cannot afford to read every file (the
 * edit hook): the source files git knows (tracked, and untracked ones it does not ignore, never tests or build output),
 * and every import, re-export and `require()` specifier in them, from one `git ls-files` and one `git grep`.
 *
 * Reading it is slow on a large repository, and each hook is a new process, so the graph is kept on disk (graph-store.ts)
 * for the commit it was read at. A later read asks `git status` which files differ, and reads only those again.
 * Anything that stops it being read (not a repository, git out of time or failing) is a limit, never a graph with no
 * imports, and is never kept as one: the failure is remembered for a while, so later edits say so at once.
 */
import path from 'path';
import { fileSpecifiers, fileText } from './file-cache.js';
import { CANDIDATE, CANDIDATE_LINE, SKIPPED, SOURCE } from './files.js';
import { git, GIT_OUT_OF_TIME, repositoryKey, type RepositoryKey } from './git-run.js';
import { readKept, rememberFailure, storeGraph } from './graph-store.js';
import { pathKey } from './path-key.js';
import { LimitReached } from './shape.js';

const GLOBS = ['*.ts', '*.tsx', '*.mts', '*.cts', '*.js', '*.jsx', '*.mjs', '*.cjs'];
/** A quote around a specifier (a template literal counts when it has no substitution), and what may be inside one. */
const QUOTE = "['\"`]";
const INSIDE = "[^'\"`$]";
const IMPORT = String.raw`(from[[:space:]]*|(import|require)[[:space:]]*\(?[[:space:]]*)` + `${QUOTE}${INSIDE}+${QUOTE}`;
const SPECIFIER = /['"`]([^'"`$]+)['"`]$/;
/** How long the full read may take: the first edit on a large repository pays it once, and later edits read it from disk. */
const FULL_READ_MS = 4000;
const NOT_A_REPOSITORY = 'importers not searched: not a git repository';
const GIT_FAILED = 'importers not searched: git could not list the imports';

export interface ImportGraph {
    /** Every source file (absolute). */
    files: string[];
    /** Each import: the importing file (absolute) and the specifier it names. */
    imports: [string, string][];
    /** The files that may hold a write (absolute): those the write prefilter matches, so following never reads text. */
    writes: string[];
}

/** The graph, within `budgetMs` for checking what is kept (the full read, when needed, may take longer). */
export function gitImportGraph(cwd: string, budgetMs = FULL_READ_MS, mustHave: string[] = []): ImportGraph {
    const deadline = Date.now() + budgetMs;
    const key = withinBudget(() => repositoryKey(cwd, deadline));
    if (!key) throw new LimitReached(NOT_A_REPOSITORY, true);
    const kept = readKept(cwd, key);
    if (kept.failed) throw new LimitReached(kept.failed, true);
    const { dirty, added } = withinBudget(() => changedFiles(cwd, key, deadline));
    const valid = kept.graph && covers(cwd, kept.graph, added, mustHave);
    const graph = valid ? overlay(cwd, kept.graph!, new Set([...(kept.dirty ?? []), ...dirty])) : fullRead(cwd, key, dirty);
    return graph;
}

/**
 * The time budget running out while git finds the repository or what changed: a bound reached, not a failed search, so
 * not said as one (the run names its time allowed, sources.ts).
 */
function withinBudget<T>(read: () => T): T {
    try {
        return read();
    } catch (error) {
        if (error instanceof LimitReached && !error.unsearched) throw new LimitReached();
        throw error;
    }
}

/**
 * A kept graph that leaves out a file it should have (the edited file, when git tracked it at the commit) was cut short
 * or altered: it is read again rather than trusted.
 */
function covers(cwd: string, graph: ImportGraph, added: Set<string>, mustHave: string[]): boolean {
    const files = new Set(graph.files);
    return mustHave.map(file => file.split(path.sep).join('/')).every(file => added.has(file) || !SOURCE.test(file) || !kept(file) || files.has(pathKey(path.resolve(cwd, file))));
}

/** Every file's imports from git; a read that fails is remembered for this state, and is a limit. */
function fullRead(cwd: string, key: RepositoryKey, dirty: string[]): ImportGraph {
    const { listed, grepped, writing } = listImports(cwd, key);
    const absolute = (out: string) => out.split('\n').filter(line => line && kept(line)).map(file => pathKey(path.resolve(cwd, file)));
    const imports = grepped.split('\n').map(line => importOf(cwd, line)).filter((edge): edge is [string, string] => !!edge);
    const graph = { files: absolute(listed), imports, writes: absolute(writing) };
    storeGraph(cwd, key, graph, dirty);
    return graph;
}

function listImports(cwd: string, key: RepositoryKey): { listed: string; grepped: string; writing: string } {
    const deadline = Date.now() + FULL_READ_MS;
    try {
        const listed = git(cwd, ['ls-files', '-co', '--exclude-standard', '--', ...GLOBS], deadline);
        const grepped = git(cwd, ['grep', '-o', '-I', '--untracked', '-E', '-e', IMPORT, '--', ...GLOBS], deadline, [1]);
        const writing = git(cwd, ['grep', '-l', '-i', '-I', '--untracked', '-E', '-e', CANDIDATE_LINE, '--', ...GLOBS], deadline, [1]);
        if (listed === undefined || grepped === undefined || writing === undefined) throw new LimitReached(GIT_FAILED);
        return { listed, grepped, writing };
    } catch (error) {
        if (!(error instanceof LimitReached)) throw error;
        const reason = error.note ?? GIT_FAILED;
        throw new LimitReached(rememberFailure(cwd, key, reason, reason === GIT_OUT_OF_TIME), true);
    }
}

/** The kept graph with the files that differ from it now (or did when it was read) read again from disk. */
function overlay(cwd: string, graph: ImportGraph, dirty: Set<string>): ImportGraph {
    const again = new Set([...dirty].map(file => pathKey(path.resolve(cwd, file))));
    // A file that differs is read from disk; one deleted since is left out.
    const present = [...again].filter(file => fileText(file) !== undefined);
    const files = [...graph.files.filter(file => !again.has(file)), ...present];
    const imports = [...graph.imports.filter(([file]) => !again.has(file)), ...present.flatMap(file => fileSpecifiers(file).map((s): [string, string] => [file, s]))];
    const writes = [...graph.writes.filter(file => !again.has(file)), ...present.filter(file => CANDIDATE.test(fileText(file) ?? ''))];
    return { files, imports, writes };
}

/** Source files (relative to cwd) that differ from the index or HEAD, or that git does not track; tests and build output left out. */
function changedFiles(cwd: string, key: RepositoryKey, deadline: number): { dirty: string[]; added: Set<string> } {
    const status = git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'], deadline);
    if (status === undefined) throw new LimitReached(GIT_FAILED, true);
    // Paths are from the top level: a file under cwd starts with its prefix (no path resolving, so no short or linked names).
    const entries = status.split('\0').filter(entry => entry.length > 3).map(entry => ({ code: entry.slice(0, 2), file: entry.slice(3) }))
        .filter(({ file }) => file.startsWith(key.prefix)).map(({ code, file }) => ({ code, file: file.slice(key.prefix.length) }))
        .filter(({ file }) => SOURCE.test(file) && kept(file));
    // New to git since the commit (untracked, or added): a kept graph may not have them yet.
    return { dirty: entries.map(entry => entry.file), added: new Set(entries.filter(entry => entry.code === '??' || entry.code[0] === 'A').map(entry => entry.file)) };
}

/** `src/a.ts:from './b'`: the file and the specifier. */
function importOf(cwd: string, line: string): [string, string] | undefined {
    const colon = line.indexOf(':');
    const specifier = colon > 0 && kept(line.slice(0, colon)) ? SPECIFIER.exec(line.slice(colon + 1))?.[1] : undefined;
    return specifier ? [pathKey(path.resolve(cwd, line.slice(0, colon))), specifier] : undefined;
}

/** Files the write contract reads, as `rigour check` does: never tests, build output, migrations or packages. */
function kept(file: string): boolean {
    return !SKIPPED.test(file);
}

