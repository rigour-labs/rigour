/**
 * Tests for the demo command: the default run, --hooks and --cinematic, on the sample project in a temporary folder.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { defaultBaseRef, reviewChange } from '@rigour-labs/core';
import { demoCommand, type DemoOptions } from './demo.js';
import { getCliVersion } from '../utils/cli-version.js';
import { PYTHON_INJECTIONS, TS_INJECTIONS } from './demo-injections.js';
import { writeDemoFile } from './demo-scaffold.js';
import { loadConfig } from './review-config.js';

const ANSI = /\x1b\[[0-9;]*m/g;
/** The closing line, against the default branch git knows where the demo was run from, as the welcome screen names it. */
const tryIt = (base: string) => `Try it on your own branch: npx @rigour-labs/cli review --base ${base}`;
/** A folder the demo is run from: a repository whose default branch is `main`, or no repository. */
const where = { repo: '', plain: '' };

/** Everything one demo run printed, colours removed, and the sample project folders it made. */
async function run(options: DemoOptions, cwd = process.cwd()): Promise<{ out: string; dirs: string[] }> {
    const before = new Set(fs.readdirSync(os.tmpdir()));
    const chunks: string[] = [];
    const take = (...args: unknown[]) => { chunks.push(args.map(String).join(' ') + '\n'); };
    const log = vi.spyOn(console, 'log').mockImplementation(take);
    const error = vi.spyOn(console, 'error').mockImplementation(take);
    const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => { chunks.push(String(chunk)); return true; });
    try {
        await demoCommand(options, cwd);
    } finally {
        log.mockRestore();
        error.mockRestore();
        write.mockRestore();
    }
    const dirs = fs.readdirSync(os.tmpdir()).filter(d => d.startsWith('rigour-demo-') && !before.has(d)).map(d => path.join(os.tmpdir(), d));
    return { out: chunks.join('').replace(ANSI, ''), dirs };
}

describe('demoCommand', () => {
    let plain: { out: string; dirs: string[] };
    const exitCode = process.exitCode;

    beforeAll(async () => {
        where.repo = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-from-'));
        where.plain = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-from-'));
        const git = (...args: string[]) => execFileSync('git', ['-C', where.repo, ...args]);
        git('init', '-q', '-b', 'main');
        git('-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'first');
        // Kept, so the tests below can look inside the sample project.
        plain = await run({ speed: 'fast', keep: true }, where.repo);
    }, 120_000);

    afterAll(() => {
        process.exitCode = exitCode;
        for (const dir of [...(plain?.dirs ?? []), where.repo, where.plain]) if (dir) fs.rmSync(dir, { recursive: true, force: true });
    });

    it('shows nothing of the old product: no ecosystem advertising, stale commands, versions or gate counts', () => {
        for (const stale of ['Rigovo', 'Ecosystem', 'Virtual Team', 'v5.1', '27+', 'hooks init', 'rigour init', 'rigour check', 'zenodo']) {
            expect(plain.out).not.toContain(stale);
        }
    });

    it('shows the version from package.json', () => {
        expect(plain.out).toContain(`Rigour ${getCliVersion()}`);
    });

    it('walks through setup, brief, review and learn in order', () => {
        const steps = ['1. Setup', '2. Brief before work', '3. Review after the change', '4. Fix, then learn from it', '5. The next change'];
        const at = steps.map(step => plain.out.indexOf(step));
        expect(at.every(i => i >= 0)).toBe(true);
        expect([...at].sort((a, b) => a - b)).toEqual(at);
        for (const command of ['$ rigour setup', '$ rigour brief', '$ rigour review', '$ rigour learn HEAD']) expect(plain.out).toContain(command);
    });

    it('briefs the agent with the sample project\'s AGENTS.md rules before it writes', () => {
        expect(plain.out).toContain('Rigour briefing for branch:invoice-webhooks');
        expect(plain.out).toMatch(/\[must\] Read secrets with `env\(\)`.*\(AGENTS\.md\)/);
    });

    it('reviews the change with the real review: the made-up package and the header sent on a redirect, then an incomplete review of the fix', () => {
        expect(plain.out).toContain('✘ 2 things to fix before this is ready');
        expect(plain.out).toContain('[credential-redirect]');
        expect(plain.out).toContain("Import 'webhook-signer-pro' does not resolve");
        // The fix clears the two findings. The demo runs without an independent judge for its two orders.
        const afterFix = plain.out.split('The agent drops the made-up package')[1].split('Both are committed.')[0];
        expect(afterFix).not.toContain('things to fix before this is ready');
        expect(afterFix).not.toContain('✔');
        expect(afterFix).toContain('Review incomplete. Must rules were not checked independently.');
        expect(afterFix).toContain("Your team's must rules. Not checked, though this change touches what they are about: 2");
    });

    it('learns a rule from the fix with rigour learn, and the next review catches the same bug with it', () => {
        expect(plain.out).toMatch(/Learning from fix [0-9a-f]{8} \(1 changed file\(s\)\)/);
        expect(plain.out).toContain('1 rule(s) learned, 0 rejected');
        expect(plain.out).toContain('From a past fix here, never blocks: 1 place');
        expect(plain.out).toMatch(/src\/status\.ts:2 {2}\[learned\/require-option-redirect-[0-9a-f]+\]/);
        expect(plain.dirs).toHaveLength(1);
        const rules = fs.readdirSync(path.join(plain.dirs[0], '.rigour', 'rules'));
        expect(rules).toEqual([expect.stringMatching(/^require-option-redirect-[0-9a-f]+\.json$/)]);
    });

    it('commits only inside the sample project, never with the person\'s hooks, and switches it on as setup does', () => {
        const git = path.join(plain.dirs[0], '.git');
        expect(fs.existsSync(path.join(git, 'rigour-enabled'))).toBe(true);
        expect(fs.readFileSync(path.join(git, 'info', 'exclude'), 'utf8')).toContain('.rigour/');
        expect(fs.readdirSync(path.join(git, 'demo-no-hooks'))).toEqual([]);
    });

    it("ends with one line on how to try it, against the default branch of the repository it was run from, and reports no error", () => {
        expect(plain.out.trimEnd().split('\n').pop()).toBe(tryIt('main'));
        expect(plain.out).not.toContain('Demo error');
    });

    it('with --hooks, shows the brief the edit hook gives before the first edit of src/http.ts', async () => {
        const { out, dirs } = await run({ hooks: true, speed: 'fast' }, where.plain);
        expect(out).toContain('Rigour, before you edit src/http.ts: what this team asks of this file.');
        expect(plain.out).not.toContain('Rigour, before you edit');
        // Without --keep the sample project is gone when the demo ends, and the demo never pointed at it.
        expect(dirs).toEqual([]);
        expect(out).toContain('in a temporary folder, removed when the demo ends (--keep keeps it)');
        expect(out).not.toContain(os.tmpdir());
        // Run from no repository: the closing line names the branch to put in, as the welcome screen does.
        expect(out.trimEnd().split('\n').pop()).toBe(tryIt('<your default branch>'));
    }, 120_000);

    it('with --keep, keeps the sample project and says where it is, before the closing line', () => {
        expect(plain.dirs).toHaveLength(1);
        expect(plain.out).toContain(`Kept in ${plain.dirs[0]} (--keep): delete the folder when you are done with it.`);
        expect(plain.out.trimEnd().split('\n').pop()).toBe(tryIt('main'));
    });

    it('with --cinematic at fast speed, runs the same loop with typed narration', async () => {
        const { out } = await run({ cinematic: true, speed: 'fast' });
        expect(out).toContain('1 rule(s) learned');
        expect(out).toContain('Rigour, before you edit src/http.ts');
        expect(out.trimEnd().split('\n').pop()).toBe(tryIt(defaultBaseRef(process.cwd()) ?? '<your default branch>'));
    }, 120_000);

    it('refuses a --repo address that is not a plain https URL, before cloning anything', async () => {
        const { out, dirs } = await run({ repo: 'https://example.com/x;rm -rf ~', speed: 'fast' });
        expect(out).toContain('Invalid repo URL');
        expect(dirs).toEqual([]);
    });
});

describe('what rigour demo --repo writes into a clone', () => {
    /** A stand-in for a cloned repository of one language: one commit, nothing installed. */
    function standIn(files: Record<string, string>): string {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-repo-'));
        for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text);
        const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args]);
        git('init', '-q', '-b', 'main');
        git('add', '-A');
        git('-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'first');
        return dir;
    }

    it.each([
        ['TypeScript or JavaScript', TS_INJECTIONS, { 'package.json': JSON.stringify({ name: 'app', type: 'module' }), 'index.js': 'export const a = 1;\n' }],
        ['Python', PYTHON_INJECTIONS, { 'pyproject.toml': '[project]\nname = "app"\nversion = "0.1"\ndependencies = ["requests"]\n', 'app.py': 'A = 1\n' }],
    ])('in a %s repository: every mistake is one the review reports as a thing to fix', async (_language, injections, files) => {
        const dir = standIn(files);
        try {
            for (const injection of injections) await writeDemoFile(dir, injection.filename, injection.code);
            const result = await reviewChange({ cwd: dir, config: await loadConfig(dir, {}), record: false, typed: true });
            const flagged = new Set(result.findings.flatMap(finding => finding.files ?? []));
            expect(injections.map(injection => injection.filename).filter(file => !flagged.has(file))).toEqual([]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }, 60_000);
});
