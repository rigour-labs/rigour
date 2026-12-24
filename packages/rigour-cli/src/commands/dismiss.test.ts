import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dismissedKeys } from '@rigour-labs/core';
import { dismissCommand } from './dismiss.js';

// A person at their terminal types what it asks for; that an agent cannot is only-a-person.test.ts's to show.
vi.mock('./rules-person.js', async original => ({ ...await original<typeof import('./rules-person.js')>(), decidedByAPerson: async () => undefined }));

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
        expect(result.stderr).toContain(`The reason is too short (2 characters; at least 5)`);
        expect(dismissedKeys(repo).size).toBe(0);
    });
});

describe('rigour dismiss and where the dismissal goes', () => {
    it('says to commit the file when git tracks .rigour/ (a team setup)', async () => {
        // A team setup's .gitignore: .rigour/* out, the files the team shares in.
        fs.writeFileSync(path.join(repo, '.gitignore'), '.rigour/*\n!.rigour/dismissed.json\n');
        const result = await run(REPORTED, 'test fixture, never deployed');
        expect(result.stdout).toContain(`Commit ${path.join('.rigour', 'dismissed.json')} so it stays quiet for everyone.`);
    });

    it('with no setup at all, keeps .rigour/ out of git status first, and says it stays on this machine', async () => {
        const result = await run(REPORTED, 'test fixture, never deployed');
        expect(fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8').split('\n')).toContain('.rigour/');
        expect(result.stdout).toContain('Kept on this machine: git ignores .rigour/ here');
    });

    it('says it stays on this machine when a personal setup excludes .rigour/ from git, never to commit it', async () => {
        fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), '\n.rigour/\n');
        const result = await run(REPORTED, 'test fixture, never deployed');
        expect(result.stdout).toContain('Kept on this machine: git ignores .rigour/ here');
        expect(result.stdout).toContain('git add -f');
        expect(result.stdout).not.toContain('so it stays quiet for everyone');
    });
});
