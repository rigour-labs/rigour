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

export class GitDiffError extends Error {}

export function diffFromGit(cwd: string, source: DiffSource = { mode: 'working' }): string {
    try {
        return readDiff(cwd, source);
    } catch (error) {
        // git's own plumbing error ("fatal: Not a valid object name origin/main") becomes the line a person acts on.
        const problem = error instanceof GitDiffError ? gitSourceProblem(cwd, source.mode === 'base' ? { base: source.base } : {}) : undefined;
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
        cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    });
    if (result.status !== 0 && result.status !== 1) throw new GitDiffError(`git diff for new file ${file} failed: ${result.stderr.trim()}`);
    return result.stdout;
}

function hasHead(cwd: string): boolean {
    return spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd }).status === 0;
}

function git(cwd: string, args: string[]): string {
    const result = spawnSync('git', [...PLAIN_NAMES, ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (result.error) throw new GitDiffError(`git is not available: ${result.error.message}`);
    if (result.status !== 0) throw new GitDiffError(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
    return result.stdout;
}
