import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { learnCommand } from './learn.js';

const BEFORE = "export async function post(url: string, init: RequestInit) {\n  return fetch(url, init);\n}\n";
const AFTER = "export async function post(url: string, init: RequestInit) {\n  return fetch(url, { ...init, redirect: 'manual' });\n}\n";

describe('learnCommand', () => {
    let cwd: string;
    let log: MockInstance<(...args: unknown[]) => void>;
    let error: MockInstance<(...args: unknown[]) => void>;
    beforeEach(() => {
        cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-cli-'));
        fs.mkdirSync(path.join(cwd, 'src'));
        fs.writeFileSync(path.join(cwd, 'old.ts'), BEFORE);
        fs.writeFileSync(path.join(cwd, 'src', 'http.ts'), AFTER);
        log = vi.spyOn(console, 'log').mockImplementation(() => {});
        error = vi.spyOn(console, 'error').mockImplementation(() => {});
        process.exitCode = undefined;
    });
    afterEach(() => {
        log.mockRestore();
        error.mockRestore();
        process.exitCode = undefined;
        fs.rmSync(cwd, { recursive: true, force: true });
    });

    it('learns from --before/--after and saves the rule', async () => {
        await learnCommand(cwd, undefined, { before: 'old.ts', after: 'src/http.ts' });
        const saved = fs.readdirSync(path.join(cwd, '.rigour', 'rules'));
        expect(saved).toHaveLength(1);
        const rule = JSON.parse(fs.readFileSync(path.join(cwd, '.rigour', 'rules', saved[0]), 'utf8'));
        expect(rule.pattern).toMatchObject({ template: 'require-option', property: 'redirect', value: 'manual' });
        expect(rule.source).toEqual({ file: 'src/http.ts', function: 'post' });
        // Advice by default, scoped to the fixed file's top-level folder (no package.json below the root here).
        expect(rule.blocking).toBeUndefined();
        expect(rule.within).toBe('src');
        expect(log.mock.calls.flat().join('\n')).toContain('advises when it fires');
    });

    it('saves a blocking rule with --block and a wider one with --within', async () => {
        await learnCommand(cwd, undefined, { before: 'old.ts', after: 'src/http.ts', block: true, within: '.' });
        const [file] = fs.readdirSync(path.join(cwd, '.rigour', 'rules'));
        const rule = JSON.parse(fs.readFileSync(path.join(cwd, '.rigour', 'rules', file), 'utf8'));
        expect(rule.blocking).toBe(true);
        expect(rule.within).toBeUndefined();
        expect(log.mock.calls.flat().join('\n')).toContain('blocks a review and a push');
    });

    it('saves nothing on --dry-run and reports JSON', async () => {
        await learnCommand(cwd, undefined, { before: 'old.ts', after: 'src/http.ts', dryRun: true, json: true });
        expect(fs.existsSync(path.join(cwd, '.rigour'))).toBe(false);
        const report = JSON.parse(String(log.mock.calls[0][0]));
        expect(report.learned).toHaveLength(1);
        expect(report.saved).toEqual([]);
    });

    it('replaces a saved rule with the same pattern instead of adding a second one', async () => {
        await learnCommand(cwd, undefined, { before: 'old.ts', after: 'src/http.ts' });
        const [first] = fs.readdirSync(path.join(cwd, '.rigour', 'rules'));
        await learnCommand(cwd, undefined, { before: 'old.ts', after: 'src/http.ts', within: '.' });
        const saved = fs.readdirSync(path.join(cwd, '.rigour', 'rules'));
        expect(saved).toHaveLength(1);
        expect(saved[0]).not.toBe(first);
        expect(log.mock.calls.flat().join('\n')).toContain(`replaces ${first.replace(/\.json$/, '')}`);
    });

    it('validates a fix commit as it was made, and lists where the rule fires today apart', async () => {
        const git = (...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
        git('init', '-q'); git('config', 'user.email', 't@example.com'); git('config', 'user.name', 't'); git('config', 'commit.gpgsign', 'false');
        fs.rmSync(path.join(cwd, 'old.ts'));
        fs.writeFileSync(path.join(cwd, 'src', 'http.ts'), BEFORE);
        git('add', '-A'); git('commit', '-qm', 'base');
        fs.writeFileSync(path.join(cwd, 'src', 'http.ts'), AFTER);
        git('commit', '-qam', 'fix: do not follow redirects');
        const fix = git('rev-parse', 'HEAD').trim();
        // Code written since the fix: more calls than --max-hits, all missing the option.
        for (let i = 0; i < 4; i++) fs.writeFileSync(path.join(cwd, 'src', `later${i}.ts`), 'export function get(url: string) {\n  return fetch(url, {});\n}\n');
        git('add', '-A'); git('commit', '-qm', 'later');
        await learnCommand(cwd, fix, { dryRun: true, json: true });
        const report = JSON.parse(String(log.mock.calls[0][0]));
        expect(report.learned).toHaveLength(1);
        const [rule] = report.learned;
        expect(rule.pattern.scope).toBeUndefined(); // not narrowed to a regression guard by code written since
        expect(rule.validation.repoHits).toEqual([]);
        expect(report.openNow[rule.id]).toEqual(['src/later0.ts:2', 'src/later1.ts:2', 'src/later2.ts:2', 'src/later3.ts:2']);
    });

    it('refuses a --within folder that does not exist', async () => {
        await learnCommand(cwd, undefined, { before: 'old.ts', after: 'src/http.ts', within: 'nope/dir' });
        expect(process.exitCode).toBe(2);
        expect(error.mock.calls.flat().join('\n')).toContain('no such folder');
    });

    it('rejects missing or conflicting inputs with a usage exit code', async () => {
        await learnCommand(cwd, undefined, { before: 'old.ts' });
        expect(process.exitCode).toBe(2);
        await learnCommand(cwd, 'abc123', { before: 'old.ts', after: 'src/http.ts' });
        expect(error.mock.calls.flat().join('\n')).toContain('Give only one of');
        await learnCommand(cwd, undefined, { before: 'old.ts', after: 'src/http.ts', maxHits: '-1' });
        expect(error.mock.calls.flat().join('\n')).toContain('--max-hits');
        await learnCommand(cwd, undefined, { before: 'old.ts', after: 'src/http.ts', within: '../elsewhere' });
        expect(error.mock.calls.flat().join('\n')).toContain('--within');
        expect(fs.existsSync(path.join(cwd, '.rigour'))).toBe(false);
    });

    it('says in one line when the commit is not found, is a root commit, or there is no repository', async () => {
        const run = async (commit: string) => {
            error.mockClear();
            process.exitCode = undefined;
            await learnCommand(cwd, commit, {});
            return { code: process.exitCode, lines: error.mock.calls.map(call => String(call[0])) };
        };
        expect(await run('deadbeef')).toEqual({ code: 2, lines: [expect.stringContaining('a fix commit needs a git repository')] });
        const git = (...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
        git('init', '-q'); git('config', 'user.email', 't@example.com'); git('config', 'user.name', 't'); git('config', 'commit.gpgsign', 'false');
        git('add', '-A'); git('commit', '-qm', 'base');
        expect(await run('deadbeef')).toEqual({ code: 2, lines: [expect.stringContaining('rigour learn: deadbeef: commit not found in this repository')] });
        const root = git('rev-parse', 'HEAD');
        expect(await run(root)).toEqual({ code: 2, lines: [expect.stringContaining(`rigour learn: ${root} is a root commit: it has no parent to compare with`)] });
    });
});
