import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CI_MARKERS } from '../telemetry/telemetry.js';
import { ConfigSchema, type DeepOptions } from '../types/index.js';

/**
 * `--diff-tests` runs the change's own test runner (its node_modules/.bin/vitest or jest): never in CI or an
 * independent review, as run_code. The model-backed parts are replaced: only whether the runner is reached matters.
 */
const runs = vi.hoisted(() => ({ count: 0 }));
vi.mock('./diff-test-findings.js', async importOriginal => ({
    ...await importOriginal<typeof import('./diff-test-findings.js')>(),
    diffTestFailures: async () => { runs.count++; return []; },
}));
vi.mock('../gates/runner.js', async importOriginal => ({
    ...await importOriginal<typeof import('../gates/runner.js')>(),
    GateRunner: class { async run() { return { status: 'PASS', summary: {}, failures: [], stats: { duration_ms: 0 } }; } },
}));
const { reviewChange } = await import('./review.js');

let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const config = ConfigSchema.parse({ version: 1, gates: { unused_exports: { enabled: false }, orphan_files: { enabled: false } } });
const deep = { enabled: true, provider: 'claude', apiKey: 'test-key' } as DeepOptions;
const saved = Object.fromEntries(CI_MARKERS.map(name => [name, process.env[name]]));

beforeEach(() => {
    for (const name of CI_MARKERS) delete process.env[name];
    runs.count = 0;
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'diff-tests-trust-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src/total.ts'), 'export const total = (a: number) => a;\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feature');
    fs.writeFileSync(path.join(repo, 'src/total.ts'), 'export const total = (a: number) => a + 1;\n');
    git('commit', '-qam', 'change');
});
afterEach(() => {
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const review = (trustedRef?: string) => reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, diffTests: true, deep, ...(trustedRef ? { trustedRef } : {}) });

describe('--diff-tests on a change whose code must not run', () => {
    it('is refused in an independent review, and says why', async () => {
        const result = await review('main');
        expect(runs.count).toBe(0);
        expect(result.diffTestsRefused).toBe("--diff-tests refused: an independent review runs none of the change's code; the change's tests were not run");
        expect(result.report?.summary['diff-tests']).toBe('SKIP');
    });

    it('is refused in CI', async () => {
        process.env.GITHUB_ACTIONS = 'true';
        const result = await review();
        expect(runs.count).toBe(0);
        expect(result.diffTestsRefused).toMatch(/^--diff-tests refused: this is CI/);
    });

    it('still runs on a person\'s own machine', async () => {
        const result = await review();
        expect(runs.count).toBe(1);
        expect(result.diffTestsRefused).toBeUndefined();
    });
});
