import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reviewCommand } from './review.js';
import { reviewTaskCommand } from './review-task.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });

function tempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-git-source-'));
    dirs.push(dir);
    return dir;
}

/** A repository whose default branch is master, with one commit and no remote. */
function masterRepo(): string {
    const dir = tempDir();
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
    git('init', '-q', '-b', 'master');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 'T');
    fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = 1;\n');
    git('add', '.');
    git('commit', '-q', '-m', 'first');
    return dir;
}

/** Runs the command and returns its exit code and what it wrote on stdout and stderr. */
async function run(fn: () => Promise<unknown>): Promise<{ code: number | undefined; out: string; err: string }> {
    const out: string[] = [];
    const err: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => { out.push(String(line)); });
    vi.spyOn(console, 'error').mockImplementation((line: string) => { err.push(String(line)); });
    let code: number | undefined;
    // The first exit is the command's: the mock throws to stop it, and the command's own catch may exit again.
    vi.spyOn(process, 'exit').mockImplementation(((c: number) => { code ??= c; throw new Error(`exit ${c}`); }) as never);
    try {
        await fn();
    } catch (error) {
        if (!/^exit /.test((error as Error).message)) throw error;
    }
    return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('rigour review: where the change comes from', () => {
    it('names the default branch and the command to run when --base is not here, with exit 2 and no git plumbing', async () => {
        const dir = masterRepo();
        const { code, err } = await run(() => reviewCommand(dir, { base: 'origin/main' }));
        expect(code).toBe(2);
        expect(err).toContain('origin/main is not a branch or commit in this repository. Its default branch looks like master: rigour review --base master');
        expect(err).not.toMatch(/fatal:|merge-base/);
    });

    it('says it needs a git repository, or a diff, outside one', async () => {
        const { code, err, out } = await run(() => reviewCommand(tempDir(), { json: true }));
        expect(code).toBe(2);
        expect(JSON.parse(out)).toEqual({ error: 'INPUT_ERROR', message: 'rigour review needs a git repository: run it inside one, or pass --diff <file>.' });
        expect(err).toBe('');
    });

    it('says what to run instead when the branch has nothing since its base', async () => {
        const dir = masterRepo();
        const { code, out } = await run(() => reviewCommand(dir, { base: 'master' }));
        expect(code).toBe(0);
        expect(out).toContain('No changes to review.');
        expect(out).toContain('Nothing on this branch since master. Run it on your feature branch, or review uncommitted work with: rigour review');
    });
});

describe('rigour review-task', () => {
    it('refuses a base that is not here in one line, naming itself', async () => {
        const dir = masterRepo();
        await expect(reviewTaskCommand(dir, { base: 'origin/main' })).rejects.toThrow('origin/main is not a branch or commit in this repository. Its default branch looks like master: rigour review-task --base master');
    });
});
