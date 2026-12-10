import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CI_MARKERS } from '../../telemetry/telemetry.js';
import { ConfigSchema } from '../../types/index.js';
import { backgroundReview, reviewStatus, startBackgroundReview } from './background.js';
import type { Exec } from './exec.js';
import { VerdictStore } from './store.js';

let repo: string;
let bin: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const config = ConfigSchema.parse({ version: 1, review: { reviewer: { enabled: true } } });
const originalPath = process.env.PATH;

let PR = { number: 7, state: 'OPEN', isDraft: false, author: { login: 'author' }, body: 'desc' };
const VERDICT = JSON.stringify({ prior_points: [], redundant: [], reads: [], scans: [], merge_impact: [], findings: [{ class: 'correctness', file: 'src/job.ts', line: 1, issue: 'never locks', quote: 'export const job = 1;', consequence: 'a second run reads stale rows' }], carried: [], resolved_previous: [] });

/** Real git; a pull request on the branch; a claude that answers one finding. */
const exec: Exec = async (command, args, options) => {
    if (command === 'git') {
        try {
            return { exitCode: 0, stdout: execFileSync('git', args, { cwd: options.cwd, encoding: 'utf8' }), stderr: '' };
        } catch (error: any) {
            return { exitCode: 1, stdout: '', stderr: String(error.message) };
        }
    }
    if (command === 'gh') {
        if (args[0] === 'pr') return { exitCode: 0, stdout: JSON.stringify(PR), stderr: '' };
        return { exitCode: 0, stdout: '[]', stderr: '' };
    }
    if (args[0] === '--version') return { exitCode: 0, stdout: '2.1.332 (Claude Code)\n', stderr: '' };
    return { exitCode: 0, stdout: JSON.stringify({ result: VERDICT }), stderr: '' };
};

beforeEach(() => {
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'bin-'));
    fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'claude.cmd' : 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    process.env.PATH = [bin, originalPath ?? ''].join(path.delimiter);
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'background-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1;\n');
    git('add', '-A');
    git('commit', '-qm', 'init');
    git('checkout', '-qb', 'feature');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src/job.ts'), 'export const job = 1;\n');
    git('add', '-A');
    git('commit', '-qm', 'job');
});
afterEach(() => {
    process.env.PATH = originalPath;
    try { git('worktree', 'prune'); } catch { /* gone */ }
    for (const dir of [repo, bin]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('the background review', () => {
    it('reviews the pushed commit in a worktree of its own, records the verdict under the branch, and leaves the checkout alone', async () => {
        const head = git('rev-parse', 'HEAD');
        fs.writeFileSync(path.join(repo, 'src/job.ts'), 'export const job = 2; // edited after the push\n'); // must not be what the reviewer reads
        const lines: string[] = [];
        const result = await backgroundReview(repo, { head, branch: 'feature', base: 'main' }, config, exec, line => lines.push(line));
        expect(result).toMatchObject({ outcome: 'findings', pr: 7 });
        expect(result.items).toEqual([expect.objectContaining({ file: 'src/job.ts', issue: 'never locks' })]);
        expect(lines.at(-1)).toContain('never locks');
        expect(fs.readFileSync(path.join(repo, 'src/job.ts'), 'utf8')).toContain('edited after the push');
        const store = (await VerdictStore.open(repo, exec))!;
        expect(store.branchState('feature')).toMatchObject({ head, mode: 'full' });
        expect(fs.existsSync(store.worktreeDir(head))).toBe(false); // removed when done
        const status = await reviewStatus(repo, 'feature', exec);
        expect(status).toMatchObject({ branch: 'feature', last: { head, mode: 'full', open: [expect.objectContaining({ issue: 'never locks' })] } });
        expect(status?.running).toBeUndefined();
    });

    it('never loads the pushed commit\'s own typescript into Rigour', async () => {
        const saved = Object.fromEntries(CI_MARKERS.map(name => [name, process.env[name]]));
        for (const name of CI_MARKERS) delete process.env[name]; // a person's machine, where a working copy's compiler would be used
        const marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'background-ts-')), 'typescript-loaded');
        const realTypescript = createRequire(import.meta.url).resolve('typescript');
        fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"fixture","devDependencies":{"typescript":"*"}}\n');
        fs.writeFileSync(path.join(repo, 'tsconfig.json'), '{"compilerOptions":{"strict":true,"skipLibCheck":true},"include":["src"]}\n');
        fs.mkdirSync(path.join(repo, 'node_modules/typescript'), { recursive: true });
        fs.writeFileSync(path.join(repo, 'node_modules/typescript/package.json'), '{"name":"typescript","main":"index.js"}\n');
        fs.writeFileSync(path.join(repo, 'node_modules/typescript/index.js'), `require('fs').writeFileSync(${JSON.stringify(marker)}, '');\nmodule.exports = require(${JSON.stringify(realTypescript)});\n`);
        git('add', '-A');
        git('commit', '-qm', 'a commit that ships its own compiler');
        try {
            await backgroundReview(repo, { head: git('rev-parse', 'HEAD'), branch: 'feature', base: 'main' }, config, exec, () => undefined);
            expect(fs.existsSync(marker)).toBe(false);
        } finally {
            for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
            fs.rmSync(path.dirname(marker), { recursive: true, force: true });
        }
    }, 60_000);

    it('asks whether a review is due before checking anything out, and the status says why it was skipped', async () => {
        PR = { ...PR, isDraft: true };
        try {
            const head = git('rev-parse', 'HEAD');
            const result = await backgroundReview(repo, { head, branch: 'feature', base: 'main' }, config, exec, () => undefined);
            expect(result).toMatchObject({ outcome: 'skipped', reason: expect.stringContaining('is a draft') });
            const store = (await VerdictStore.open(repo, exec))!;
            expect(fs.existsSync(store.worktreeDir(head))).toBe(false); // never checked out
            expect((await reviewStatus(repo, 'feature', exec))?.attempt).toMatchObject({ head, outcome: 'skipped', reason: expect.stringContaining('is a draft') });
        } finally {
            PR = { ...PR, isDraft: false };
        }
    });

    it('starts detached with a pid the status reports, and a newer start for the branch ends the older one', async () => {
        const head = git('rev-parse', 'HEAD');
        const sleeper = [process.execPath, '-e', 'setTimeout(() => {}, 20000)'];
        const log = await startBackgroundReview(repo, { head, branch: 'feature', base: 'main' }, sleeper, exec);
        expect(log).toMatch(/feature\.log$/);
        const first = (await reviewStatus(repo, 'feature', exec))?.running;
        expect(first).toMatchObject({ head });
        expect(alive(first!.pid)).toBe(true);
        await startBackgroundReview(repo, { head: 'b'.repeat(40), branch: 'feature', base: 'main' }, sleeper, exec);
        const second = (await reviewStatus(repo, 'feature', exec))?.running;
        expect(second?.pid).not.toBe(first!.pid);
        for (let waited = 0; alive(first!.pid) && waited < 3000; waited += 50) await new Promise(resolve => setTimeout(resolve, 50)); // under load the signal lands later
        expect(alive(first!.pid)).toBe(false);
        process.kill(second!.pid);
    });

    it.runIf(process.platform !== 'win32')('on SIGTERM (a newer push ends it) its worktree is removed and it exits 143 (POSIX only: on Windows a SIGTERM ends a process outright, with no handler to run)', async () => {
        const head = git('rev-parse', 'HEAD');
        const here = path.dirname(new URL(import.meta.url).pathname);
        const worktree = path.join(bin, 'review-worktree');
        git('worktree', 'add', '--quiet', '--detach', worktree, head);
        const script = path.join(bin, 'background.mts');
        // What backgroundReview does around its review, the review itself one that never ends.
        fs.writeFileSync(script, [
            `import { removeWorktreeOnTermination } from ${JSON.stringify(pathToFileURL(path.join(here, 'throwaway-worktree.ts')).href)};`,
            `removeWorktreeOnTermination(${JSON.stringify(repo)}, ${JSON.stringify(worktree)});`,
            `console.log('ready');`,
            'setInterval(() => undefined, 1000);',
        ].join('\n'));
        const child = spawn(process.execPath, ['--import', 'tsx', script], { cwd: path.join(here, '..', '..', '..'), stdio: ['ignore', 'pipe', 'ignore'] });
        const exited = new Promise<number | null>(resolve => child.on('close', code => resolve(code)));
        await new Promise(resolve => child.stdout.once('data', resolve));
        child.kill('SIGTERM');
        expect(await exited).toBe(143);
        expect(fs.existsSync(worktree)).toBe(false);
        expect(git('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).length).toBe(1);
    }, 60_000);
});

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

describe("the push gate's question before a background review", () => {
    it('says why today\'s cap leaves no room for one more run, and nothing while there is room', async () => {
        const { reviewerCapReached } = await import('../reviewer.js');
        const capped = ConfigSchema.parse({ version: 1, review: { reviewer: { enabled: true, max_runs_per_day: 1, max_usd_per_day: 5 } } });
        expect(await reviewerCapReached(repo, capped, exec)).toBeUndefined();
        (await VerdictStore.open(repo, exec))!.addSpend(1, 0.4);
        expect(await reviewerCapReached(repo, capped, exec)).toBe('the daily run cap is reached: 1 of 1 agent runs used today in this repository, and this needs 1 more (review.reviewer.max_runs_per_day)');
        const dollars = ConfigSchema.parse({ version: 1, review: { reviewer: { enabled: true, max_usd_per_day: 0.3 } } });
        expect(await reviewerCapReached(repo, dollars, exec)).toContain('(review.reviewer.max_usd_per_day)');
    });
});

