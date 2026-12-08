/**
 * A repository's import graph from git, for a process that judges one file and cannot afford to read every file (the
 * edit hook): the source files git knows (tracked, and untracked ones it does not ignore), and every import
 * specifier in them, from one `git ls-files` and one `git grep`. Undefined outside a git repository; when git takes
 * longer than the time given, a limit is reached.
 */
import { spawnSync } from 'child_process';
import path from 'path';
import { LimitReached } from './shape.js';

const GLOBS = ['*.ts', '*.tsx', '*.mts', '*.cts', '*.js', '*.jsx', '*.mjs', '*.cjs'];
const IMPORT = String.raw`(from|import)[[:space:]]*\(?[[:space:]]*['"][^'"]+['"]`;
const SPECIFIER = /['"]([^'"]+)['"]$/;
/** A graph read moments ago is still the repository's: several files in one hook call share it. */
const FRESH_MS = 2000;
/** How long git may take when the caller gives no time. */
const GIT_TIMEOUT_MS = 5000;

export interface ImportGraph {
    /** Every source file (absolute). */
    files: string[];
    /** Each import: the importing file (absolute) and the specifier it names. */
    imports: [string, string][];
}

let last: { cwd: string; at: number; graph: ImportGraph | undefined } | undefined;

export function gitImportGraph(cwd: string, timeoutMs = GIT_TIMEOUT_MS): ImportGraph | undefined {
    if (last?.cwd === cwd && Date.now() - last.at < FRESH_MS) return last.graph;
    const deadline = Date.now() + timeoutMs;
    const graph = readGraph(cwd, deadline);
    last = { cwd, at: Date.now(), graph };
    return graph;
}

function readGraph(cwd: string, deadline: number): ImportGraph | undefined {
    const listed = git(cwd, ['ls-files', '-co', '--exclude-standard', '--', ...GLOBS], deadline);
    if (listed === undefined) return undefined;
    const grepped = git(cwd, ['grep', '-o', '-I', '--untracked', '-E', '-e', IMPORT, '--', ...GLOBS], deadline) ?? '';
    const files = listed.split('\n').filter(line => line && !/(^|\/)node_modules\//.test(line)).map(file => path.resolve(cwd, file));
    const imports = grepped.split('\n').map(line => importOf(cwd, line)).filter((edge): edge is [string, string] => !!edge);
    return { files, imports };
}

/** `src/a.ts:from './b'`: the file and the specifier. */
function importOf(cwd: string, line: string): [string, string] | undefined {
    const colon = line.indexOf(':');
    const specifier = colon > 0 ? SPECIFIER.exec(line.slice(colon + 1))?.[1] : undefined;
    return specifier ? [path.resolve(cwd, line.slice(0, colon)), specifier] : undefined;
}

/**
 * The command's output; undefined when it fails (not a repository). `git grep` finding nothing is an empty result.
 * Out of time (before it starts or while it runs), a limit is reached: never read as a repository with no imports.
 */
function git(cwd: string, args: string[], deadline: number): string | undefined {
    const timeout = deadline - Date.now();
    if (timeout <= 0) throw new LimitReached();
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') throw new LimitReached();
    if (result.status === 0) return result.stdout;
    return args[0] === 'grep' && result.status === 1 ? '' : undefined;
}
