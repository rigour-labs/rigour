/**
 * The trees before and after a fix commit, extracted with `git archive` into
 * a temporary folder. Read-only against the repository: no checkout, no
 * worktree, no change to its index or refs. The folder is removed by dispose(),
 * when unpacking fails, and when Rigour is interrupted first (utils/scratch-dir.ts).
 */
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { scratchDir } from '../../utils/scratch-dir.js';

export interface FixTrees {
    commit: string;
    beforeDir: string;
    afterDir: string;
    files: string[];
    dispose(): void;
}

/**
 * Throws a one-line error a person can act on, never git's own, when `rev` is not a commit here, or is a root commit
 * (nothing before it to compare with).
 */
export function extractFixTrees(repoDir: string, rev: string): FixTrees {
    // git's stderr is kept off the terminal: what failed is said in Rigour's words below.
    const git = (...args: string[]) => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const commit = resolveCommit(repoDir, `${rev}^{commit}`);
    if (!commit) throw new Error(`${rev}: commit not found in this repository (git log lists its commits)`);
    const parent = resolveCommit(repoDir, `${commit}^`);
    if (!parent) throw new Error(`${rev} is a root commit: it has no parent to compare with, so it holds no fix to learn from`);
    const files = git('diff', '--name-only', '--diff-filter=M', parent, commit).split('\n').filter(Boolean);

    const scratch = scratchDir('rigour-learn-');
    const unpack = (sha: string, name: string): string => {
        const dir = path.join(scratch.dir, name);
        const archive = path.join(scratch.dir, `${name}.tar`);
        fs.mkdirSync(dir);
        git('archive', '--format=tar', '-o', archive, sha);
        execFileSync('tar', ['-xf', archive, '-C', dir]);
        fs.rmSync(archive);
        return dir;
    };
    try {
        return { commit, beforeDir: unpack(parent, 'before'), afterDir: unpack(commit, 'after'), files, dispose: scratch.remove };
    } catch (error) {
        scratch.remove();
        throw error;
    }
}

/** The commit `ref` names here, or undefined when it names none. */
function resolveCommit(repoDir: string, ref: string): string | undefined {
    const run = spawnSync('git', ['-C', repoDir, 'rev-parse', '--verify', '--quiet', ref], { encoding: 'utf8' });
    return run.status === 0 ? run.stdout.trim() : undefined;
}
