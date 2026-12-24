import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigSchema, ensureAutomaticIndex } from '@rigour-labs/core';
import { handleBrief } from './brief-handler.js';
import { handleRemember } from './memory-handlers.js';
import { handleRecall } from './memory-recall.js';

let repo: string;
beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-mcp-'));
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'feat/retry']);
    fs.writeFileSync(path.join(repo, 'AGENTS.md'), '- Every job in `src/jobs/` must take `withLock()` before its first read; a job that reads first double-sends.\n');
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('rigour_brief', () => {
    it('briefs any agent from its goal and files, and says so when the team switched briefings off', async () => {
        const on = await handleBrief(repo, ConfigSchema.parse({ version: 1 }), { goal: 'retry the job', files: ['src/jobs/retry.ts'] });
        expect(on.content[0].text).toContain('1. [must] Every job in `src/jobs/` must take `withLock()`');
        const off = await handleBrief(repo, ConfigSchema.parse({ version: 1, brief: { enabled: false } }), { goal: 'retry the job' });
        expect(off.content[0].text).toContain('switched off');
        const none = await handleBrief(repo, ConfigSchema.parse({ version: 1 }), { goal: 'reword the readme', files: ['README.md'] });
        expect(none.content[0].text).toContain('Nothing to brief');
        // Only files, no goal: the team's word on each file the agent is about to edit.
        fs.mkdirSync(path.join(repo, 'src/jobs'), { recursive: true });
        const perFile = await handleBrief(repo, ConfigSchema.parse({ version: 1 }), { files: ['src/jobs/retry.ts', 'README.md'] });
        expect(perFile.content[0].text).toContain('Rigour, before you edit src/jobs/retry.ts');
        expect(perFile.content[0].text).not.toContain('README.md');
        expect((await handleBrief(repo, ConfigSchema.parse({ version: 1 }), { files: ['README.md'] })).content[0].text).toContain('Nothing to brief for README.md');
    });

    it('gives the next agent a note an earlier one saved, and rigour_recall still returns it whole', async () => {
        await handleRemember(repo, 'retry_policy', 'Wrap partner calls in withRetry; never hand-roll backoff.');
        const text = (await handleBrief(repo, ConfigSchema.parse({ version: 1 }), { goal: 'retry partner calls with backoff' })).content[0].text;
        expect(text).toContain('[note] Wrap partner calls in withRetry; never hand-roll backoff. ("retry_policy", saved by an agent here on ');
        expect((await handleRecall(repo, { key: 'retry_policy' })).content[0].text).toContain('Wrap partner calls in withRetry; never hand-roll backoff.');
    });

    it('names a helper a pull brought after the index was built', async () => {
        const write = (file: string, text: string, at: Date) => { fs.mkdirSync(path.join(repo, 'src'), { recursive: true }); fs.writeFileSync(path.join(repo, file), text); fs.utimesSync(path.join(repo, file), at, at); };
        write('src/a.ts', 'export function alpha() {}\n', new Date());
        await ensureAutomaticIndex(repo, { backgroundSemantic: false });
        write('src/money.ts', 'export function formatMoney() {}\n', new Date(Date.now() + 60_000));
        expect((await handleBrief(repo, ConfigSchema.parse({ version: 1 }), { goal: 'format the money on the receipt' })).content[0].text).toContain('`formatMoney()` in src/money.ts:1');
    });
});
