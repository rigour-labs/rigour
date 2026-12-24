/**
 * The copy of the repository a plan's proof runs in: the plan's base commit, checked out in a scratch folder with a git
 * folder of its own that only reads the checkout's objects. Nothing is written to the checkout, not even to its `.git`:
 * an agent's sandbox can keep that read-only, and a test that commits or switches branches does it in the copy. Where such
 * a copy cannot be made (objects still to be fetched, files a filter of the checkout's own writes out), a worktree is.
 * A copy serves one run, and Rigour starts no git in it after that: the test may have changed its settings.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { linkDependencies } from '../deep/diff-tests/run.js';
import { removeWorktreeOnTermination } from '../review/reviewer/throwaway-worktree.js';
import { scratchDir } from '../utils/scratch-dir.js';
import { withoutGit } from '../utils/without-git.js';
import type { NotRun } from './plan-runners.js';

/** Settings of the checkout's own that decide how a file is written out. */
const WRITES_FILES = ['core.autocrlf', 'core.eol', 'core.symlinks', 'core.longpaths'];

const git = (cwd: string, args: string[]) => spawnSync('git', ['-c', `core.hooksPath=${os.devNull}`, ...args], { cwd, encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024, env: withoutGit() });
const answer = (cwd: string, args: string[]): string => (git(cwd, args).stdout ?? '').trim();

export interface ProofCopy { dir: string; remove(): void }

/** Whether `dir` now holds `base`, in a git folder of its own with the checkout's branches and tags. */
function checkedOut(top: string, dir: string, base: string): boolean {
    const common = answer(top, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    const objects = path.join(common, 'objects');
    if (!path.isAbsolute(objects) || !fs.existsSync(objects) || answer(top, ['config', '--local', '--get-regexp', '^filter\\.'])) return false;
    if (git(dir, ['init', '-q', '--template=', `--object-format=${answer(top, ['rev-parse', '--show-object-format']) || 'sha1'}`]).status !== 0) return false;
    const own = path.join(dir, '.git');
    fs.mkdirSync(path.join(own, 'objects', 'info'), { recursive: true });
    fs.writeFileSync(path.join(own, 'objects', 'info', 'alternates'), `${objects.split(path.sep).join('/')}\n`);
    fs.writeFileSync(path.join(own, 'packed-refs'), `${answer(top, ['for-each-ref', '--format=%(objectname) %(refname)'])}\n`);
    if (fs.existsSync(path.join(common, 'shallow'))) fs.copyFileSync(path.join(common, 'shallow'), path.join(own, 'shallow'));
    for (const name of WRITES_FILES) {
        const value = answer(top, ['config', '--get', name]);
        if (value) git(dir, ['config', name, value]);
    }
    return git(dir, ['checkout', '-q', '--detach', base]).status === 0;
}

/** A copy at `base` with the checkout's installed packages, or why there is none. */
export function proofCopy(top: string, base: string): ProofCopy | NotRun {
    const own = scratchDir('rigour-plan-proof-');
    if (checkedOut(top, own.dir, base)) {
        linkDependencies(top, own.dir);
        return own;
    }
    own.remove();
    const scratch = scratchDir('rigour-plan-proof-');
    const unlisten = removeWorktreeOnTermination(top, scratch.dir);
    const remove = () => {
        unlisten();
        git(top, ['worktree', 'remove', '--force', scratch.dir]);
        scratch.remove();
    };
    const added = git(top, ['worktree', 'add', '-q', '--detach', scratch.dir, base]);
    if (added.status !== 0) {
        remove();
        return { notRun: `a copy of the repository could not be made: ${(added.stderr ?? '').trim().split('\n')[0].slice(0, 200)}`, again: true };
    }
    linkDependencies(top, scratch.dir);
    return { dir: scratch.dir, remove };
}
