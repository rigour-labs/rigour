import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultBaseRef, gitSourceProblem } from './git-base.js';
import { diffFromGit, GitDiffError } from './git-diff.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

function tempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-base-'));
    dirs.push(dir);
    return dir;
}

function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** A repository on `branch` with one commit, and no remote. */
function repo(branch = 'main'): string {
    const dir = tempDir();
    git(dir, 'init', '-q', '-b', branch);
    git(dir, 'config', 'user.email', 't@example.com');
    git(dir, 'config', 'user.name', 'T');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'first');
    return dir;
}

describe('gitSourceProblem', () => {
    it('says outside a git repository in one line, with the other source the command takes', () => {
        const problem = gitSourceProblem(tempDir(), { command: 'rigour review', otherwise: '--diff <file>' });
        expect(problem).toBe('rigour review needs a git repository: run it inside one, or pass --diff <file>.');
    });

    it('names the default branch it found when the base is not here (a master repository with no remote)', () => {
        const dir = repo('master');
        expect(defaultBaseRef(dir)).toBe('master');
        expect(gitSourceProblem(dir, { base: 'origin/main' })).toBe('origin/main is not a branch or commit in this repository. Its default branch looks like master: rigour review --base master');
    });

    it("prefers origin's default branch (origin/HEAD) when git knows it", () => {
        const upstream = repo('trunk');
        const dir = tempDir();
        git(dir, 'clone', '-q', upstream, '.');
        expect(defaultBaseRef(dir)).toBe('origin/trunk');
        expect(gitSourceProblem(dir, { base: 'origin/main', command: 'rigour review-task' })).toContain('rigour review-task --base origin/trunk');
    });

    it('asks for the branch by name when there is no main or master to suggest', () => {
        const dir = repo('develop');
        expect(gitSourceProblem(dir, { base: 'origin/main' })).toMatch(/has no main or master branch\. Name the branch you will merge into \(git branch -a lists them\): rigour review --base <branch>$/);
    });

    it('says a repository with no commits has nothing to compare, and how to review the uncommitted work', () => {
        const dir = tempDir();
        git(dir, 'init', '-q', '-b', 'main');
        expect(gitSourceProblem(dir, { base: 'main' })).toMatch(/no commits yet.*rigour review$/);
        expect(gitSourceProblem(dir)).toBeUndefined();
    });

    it('finds nothing in the way when the base is here', () => {
        const dir = repo('main');
        git(dir, 'checkout', '-q', '-b', 'feature');
        expect(gitSourceProblem(dir, { base: 'main' })).toBeUndefined();
        expect(gitSourceProblem(dir)).toBeUndefined();
    });
});

describe('diffFromGit', () => {
    it("replaces git's plumbing error with the line a person acts on", () => {
        const dir = repo('master');
        expect(() => diffFromGit(dir, { mode: 'base', base: 'origin/main' })).toThrow(GitDiffError);
        expect(() => diffFromGit(dir, { mode: 'base', base: 'origin/main' })).toThrow(/Its default branch looks like master/);
        expect(() => diffFromGit(tempDir())).toThrow(/needs a git repository/);
    });
});
