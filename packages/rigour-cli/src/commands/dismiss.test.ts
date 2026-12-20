import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dismissedKeys } from '@rigour-labs/core';
import { dismissCommand, MIN_REASON_LENGTH } from './dismiss.js';

let repo: string;
let exitCode: typeof process.exitCode;
const REPORTED = '0123456789abcdef';

beforeEach(() => {
    exitCode = process.exitCode;
    process.exitCode = 0;
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dismiss-cli-'));
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
    fs.mkdirSync(path.join(repo, '.rigour'));
    // What `rigour review` remembers of the findings it reported here (check-outcomes.ts rememberReported).
    fs.writeFileSync(path.join(repo, '.rigour', 'reported-findings.json'), JSON.stringify({ [REPORTED]: 'semantic-bugs' }));
});
afterEach(() => {
    process.exitCode = exitCode;
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    vi.restoreAllMocks();
});

function run(key: string, reason: string) {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    return dismissCommand(repo, key, { reason }).then(() => ({
        code: process.exitCode,
        stderr: err.mock.calls.flat().join('\n'),
        stdout: out.mock.calls.flat().join('\n'),
    }));
}

describe('rigour dismiss', () => {
    it('dismisses a key Rigour reported in this repository', async () => {
        const result = await run(REPORTED, 'test fixture, never deployed');
        expect(result.code).toBe(0);
        expect(result.stdout).toContain(`Dismissed ${REPORTED}`);
        expect(dismissedKeys(repo).has(REPORTED)).toBe(true);
    });

    it('refuses a well-formed key no review reported here, and records nothing', async () => {
        const result = await run('fedcba9876543210', 'looks fine to me');
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('No finding with key fedcba9876543210 has been reported in this repository');
        expect(dismissedKeys(repo).size).toBe(0);
    });

    it('refuses something that is not a key at all', async () => {
        const result = await run('made-up-key', 'looks fine to me');
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('Not a finding key: made-up-key');
    });

    it('accepts a key dismissed before again, so a repeat is harmless', async () => {
        await run(REPORTED, 'test fixture, never deployed');
        fs.writeFileSync(path.join(repo, '.rigour', 'reported-findings.json'), '{}');
        const again = await run(REPORTED, 'test fixture, never deployed');
        expect(again.code).toBe(0);
    });

    it('says plainly that a reason like "ok" is too short, and how long it must be', async () => {
        const result = await run(REPORTED, 'ok');
        expect(result.code).toBe(1);
        expect(result.stderr).toContain(`The reason is too short (2 characters; at least ${MIN_REASON_LENGTH})`);
        expect(dismissedKeys(repo).size).toBe(0);
    });
});
