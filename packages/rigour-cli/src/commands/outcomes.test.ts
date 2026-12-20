import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { outcomesCommand } from './outcomes.js';

let repo: string;
const saved = { RIGOUR_OUTCOMES: process.env.RIGOUR_OUTCOMES };
beforeEach(() => {
    delete process.env.RIGOUR_OUTCOMES;
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'outcomes-cli-'));
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
});
afterEach(() => {
    if (saved.RIGOUR_OUTCOMES === undefined) delete process.env.RIGOUR_OUTCOMES; else process.env.RIGOUR_OUTCOMES = saved.RIGOUR_OUTCOMES;
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    vi.restoreAllMocks();
});

describe('rigour outcomes', () => {
    it('exits 0 with the reason when the outcome loop is off, so a CI step stays green', async () => {
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        expect(await outcomesCommand(repo, { outcomes: false })).toBe(0);
        expect(out.mock.calls.flat().join('\n')).toContain('Nothing read (flag): the outcome loop is off');
        out.mockClear();
        expect(await outcomesCommand(repo, { json: true })).toBe(0);
        expect(JSON.parse(String(out.mock.calls[0][0]))).toMatchObject({ switch: { enabled: false }, read: 0 });
    });
});

describe('rigour outcomes when GitHub cannot be reached', () => {
    it('prints one readable line and exits 1 instead of a stack trace', async () => {
        const core = await import('@rigour-labs/core');
        vi.spyOn(core, 'runOutcomes').mockRejectedValue(new Error('could not list merged pull requests: Post "https://api.github.com/graphql": dial tcp: connection refused\n    at mergedPrs (x.js:1:1)'));
        const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        expect(await outcomesCommand(repo, { outcomes: true })).toBe(1);
        const printed = err.mock.calls.flat().map(String);
        expect(printed).toHaveLength(1);
        expect(printed[0]).toContain('could not read pull requests: could not list merged pull requests');
        expect(printed[0]).not.toContain('\n');
        expect(printed[0]).not.toContain('at mergedPrs');
    });
});
