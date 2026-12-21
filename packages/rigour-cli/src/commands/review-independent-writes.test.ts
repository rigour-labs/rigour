/**
 * `rigour review --independent` reviews someone else's checkout: it writes nothing into that checkout's local state
 * (its event log, its findings record, in its git directory). A review of one's own branch keeps them.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localStateDir } from '@rigour-labs/core';

// The event log is written only for the repository of this run's profile (own-repository.ts): what is asserted is
// whether the review asks for it to be written.
const recordPrCatches = vi.hoisted(() => vi.fn());
vi.mock('@rigour-labs/core', async original => ({ ...(await original<typeof import('@rigour-labs/core')>()), recordPrCatches }));

import { reviewCommand } from './review.js';

let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'review-independent-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    fs.writeFileSync(path.join(repo, 'rigour.yml'), 'version: 1\ngates:\n  unused_exports: { enabled: false }\n  orphan_files: { enabled: false }\n  redundancy: { enabled: false }\n');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src/a.ts'), 'export const a = 1;\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feature');
    // A blocking finding on a changed line, so a review has something to record.
    fs.writeFileSync(path.join(repo, 'src/a.ts'), "import { exec } from 'child_process';\nexport const run = (name: string) => exec(`ls ${name}`);\nexport const a = new Buffer(1);\n");
    git('add', '-A');
    git('commit', '-qm', 'change');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(process, 'exit').mockImplementation(((code: number) => { throw new Error(`exit ${code}`); }) as never);
});
afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const reported = () => fs.existsSync(path.join(localStateDir(repo), 'reported-findings.json'));
const run = (options: Record<string, unknown>) => reviewCommand(repo, { json: true, base: 'main', ...options }).catch((error: Error) => {
    if (!/^exit \d$/.test(error.message)) throw error;
});

describe('rigour review --independent', () => {
    it("writes neither the event log nor the findings record into the checkout's local state; an own review writes both", async () => {
        await run({ independent: true });
        expect(recordPrCatches).not.toHaveBeenCalled();
        expect(reported()).toBe(false);
        await run({});
        expect(recordPrCatches).toHaveBeenCalledTimes(1);
        expect(reported()).toBe(true);
    }, 120_000);
});
