/**
 * The diff to review, taken from git so callers do not have to build one.
 *
 * - working: uncommitted changes against HEAD, staged or not, plus new files
 *   git does not track yet (what an agent has just written).
 * - base: everything on this branch since it left `base` (the merge-base),
 *   including uncommitted changes (what a pull request contains).
 * - since: everything after `commit`, committed or not, plus untracked files
 *   (what an agent session wrote, even if it committed along the way).
 *
 * An untracked file an earlier version of Rigour left in `.rigour/` as its own
 * machine-local state (an event log, a cache) is never part of the change.
 */
import { spawnSync } from 'child_process';
import { isLocalStateFile } from '../utils/local-state.js';
import { gitSourceProblem } from './git-base.js';

/** Readers of this diff expect a/ and b/; a user's diff.noprefix or diff.mnemonicPrefix would change them. */
const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'];

/** And names as they are: git would write `caf\303\251.ts`, in quotes, which names no file. */
const PLAIN_NAMES = ['-c', 'core.quotePath=false'];

export type DiffSource = { mode: 'working' } | { mode: 'base'; base: string } | { mode: 'since'; commit: string };

/** The most of a change Rigour reads: past it a diff is generated files or the wrong base, not something to review. */
const MAX_DIFF_BYTES = 256 * 1024 * 1024;

export class GitDiffError extends Error {}
/** The change is more than Rigour reads, said with what makes it so large. */
export class DiffTooLargeError extends GitDiffError {}

export function diffFromGit(cwd: string, source: DiffSource = { mode: 'working' }): string {
    try {
        return readDiff(cwd, source);
    } catch (error) {
        // git's own plumbing error ("fatal: Not a valid object name origin/main") becomes the line a person acts on.
        const problem = error instanceof GitDiffError && !(error instanceof DiffTooLargeError) ? gitSourceProblem(cwd, source.mode === 'base' ? { base: source.base } : {}) : undefined;
        throw problem ? new GitDiffError(problem) : error;
    }
}

function readDiff(cwd: string, source: DiffSource): string {
    if (source.mode === 'base') {
        const mergeBase = git(cwd, ['merge-base', source.base, 'HEAD']).trim();
        return git(cwd, ['diff', ...DIFF_FLAGS, mergeBase]);
    }
    if (source.mode === 'since') {
        return git(cwd, ['diff', ...DIFF_FLAGS, source.commit]) + untrackedFiles(cwd).map(file => newFileDiff(cwd, file)).join('');
    }
    const tracked = hasHead(cwd) ? git(cwd, ['diff', ...DIFF_FLAGS, 'HEAD']) : '';
    return tracked + untrackedFiles(cwd).map(file => newFileDiff(cwd, file)).join('');
}

function untrackedFiles(cwd: string): string[] {
    return git(cwd, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(file => file && !isLocalStateFile(file));
}

/** `git diff --no-index` exits 1 when the files differ, which for a new file is always. */
function newFileDiff(cwd: string, file: string): string {
    const result = spawnSync('git', [...PLAIN_NAMES, 'diff', ...DIFF_FLAGS, '--no-index', '--', '/dev/null', file], {
        cwd, encoding: 'utf8', maxBuffer: MAX_DIFF_BYTES,
    });
    if (tooMuch(result.error)) throw new DiffTooLargeError(`The new file ${file} is too large to review (over ${MAX_DIFF_BYTES / 1024 / 1024} MB). Have git ignore it, or commit it on its own.`);
    if (result.status !== 0 && result.status !== 1) throw new GitDiffError(`git diff for new file ${file} failed: ${result.stderr.trim()}`);
    return result.stdout;
}

function hasHead(cwd: string): boolean {
    return spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd }).status === 0;
}

/** Node stops a command that writes more than it was given room for: git ran, and said too much. */
const tooMuch = (error: Error | undefined): boolean => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOBUFS';

/** What makes a change too large, and against what: a wrong base is as likely as a large file. */
function tooLarge(cwd: string, args: string[], limit: number): string {
    const against = args.at(-1) ?? 'HEAD';
    const changed = spawnSync('git', [...PLAIN_NAMES, 'diff', '--no-ext-diff', '--numstat', '-z', '--no-renames', against], { cwd, encoding: 'utf8', maxBuffer: MAX_DIFF_BYTES, timeout: 120_000 });
    const files = (changed.stdout ?? '').split('\0').map(row => row.split('\t')).filter(row => row.length === 3).map(([added, removed, file]) => ({ file, lines: (Number(added) || 0) + (Number(removed) || 0) }));
    const largest = files.sort((a, b) => b.lines - a.lines).slice(0, 3).map(f => `${f.file} (${f.lines} lines)`).join(', ');
    return `The change since ${against.slice(0, 12)} is too large to review: its diff is over ${Math.floor(limit / 1024 / 1024)} MB${files.length ? `, ${files.length} files, the largest ${largest}` : ''}. If that is more than was changed here, it is compared with the wrong branch: name the one it merges into with --base.`;
}

/** What some commits changed: `from..to`, or `from...to` for what `to` did since the two parted. */
export function diffOfCommits(cwd: string, range: string): string {
    if (range.startsWith('-')) throw new GitDiffError(`${range} names no commits`);
    return git(cwd, ['diff', ...DIFF_FLAGS, range]);
}

export function git(cwd: string, args: string[], limit = MAX_DIFF_BYTES): string {
    const result = spawnSync('git', [...PLAIN_NAMES, ...args], { cwd, encoding: 'utf8', maxBuffer: limit });
    if (tooMuch(result.error)) throw args[0] === 'diff' ? new DiffTooLargeError(tooLarge(cwd, args, limit)) : new GitDiffError(`git ${args[0]} listed more than Rigour reads (over ${Math.floor(limit / 1024 / 1024)} MB)`);
    if (result.error) throw new GitDiffError(`git is not available: ${result.error.message}`);
    if (result.status !== 0) throw new GitDiffError(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
    return result.stdout;
}
