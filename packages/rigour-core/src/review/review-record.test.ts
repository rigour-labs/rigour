/**
 * What a review keeps in the person's own Rigour database (~/.rigour, RIGOUR_HOME in tests): an independent review of
 * someone else's checkout kept its scans, findings and patterns there, and decayed every other repository's patterns.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigSchema } from '../types/index.js';
import { getProjectStats } from '../storage/local-memory.js';
import { reviewChange } from './review.js';
import { localStateDir } from '../utils/local-state.js';

let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'review-record-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src/a.ts'), 'export const a = 1;\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feature');
    // A finding to keep: a deprecated API on a changed line.
    fs.writeFileSync(path.join(repo, 'src/a.ts'), 'export const a = new Buffer(1);\n');
    git('add', '-A');
    git('commit', '-qm', 'change');
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const config = ConfigSchema.parse({ version: 1, gates: { unused_exports: { enabled: false }, orphan_files: { enabled: false } } });
const scans = async () => (await getProjectStats(repo))?.totalScans ?? 0;

describe("what a review keeps in the person's own database", () => {
    it('keeps nothing of an independent review, or of one that trusts only the base, and keeps an own review', async () => {
        await reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, record: false });
        expect(await scans()).toBe(0);
        await reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, trustedRef: git('rev-parse', 'main') });
        expect(await scans()).toBe(0);
        await reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' } });
        expect(await scans()).toBe(1);
    }, 60_000);

    it("writes nothing into the checkout's local state for an independent review, and its findings record for an own one", async () => {
        const reported = path.join(localStateDir(repo), 'reported-findings.json');
        await reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, record: false });
        expect(fs.existsSync(reported)).toBe(false);
        await reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, trustedRef: git('rev-parse', 'main') });
        expect(fs.existsSync(reported)).toBe(false);
        await reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' } });
        expect(fs.existsSync(reported)).toBe(true);
    }, 60_000);
});
