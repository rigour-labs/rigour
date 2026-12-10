import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../storage/db.js';
import { getRepositoryId } from '../storage/lessons.js';
import { ConfigSchema } from '../types/index.js';
import { reviewChange } from './review.js';

/**
 * A review runs the checks twice when it compares with the base: on the change, then on the base, to leave out what
 * the base already had. Only the change's pass is kept in the local store, once, and each pass says which it is. An
 * independent review, or one told not to record (a checkout that is not the person's project), keeps nothing there.
 */
let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const config = ConfigSchema.parse({ version: 1 });
const noBase = ConfigSchema.parse({ version: 1, review: { show_preexisting: true } });
const NESTED = 'export function grade(x: number): number {\n' + Array.from({ length: 14 }, (_, i) => `  if (x === ${i}) { return ${i}; }\n`).join('') + '  return -1;\n}\n';

const stored = async () => {
    const db = (await openDatabase())!;
    try {
        const repoId = await getRepositoryId(repo);
        const scans = await db.all('SELECT id FROM scans WHERE repo = ?', repoId);
        const findings = await db.all(`SELECT id FROM findings WHERE scan_id IN (${scans.map(() => '?').join(',') || "''"})`, ...scans.map(s => s.id));
        const patterns = await db.all('SELECT id FROM patterns WHERE repo = ?', repoId);
        return { scans: scans.length, findings: findings.length, patterns: patterns.length };
    } finally {
        await db.close();
    }
};

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'review-memory-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    write('src/grade.ts', NESTED);
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feature');
    write('src/grade.ts', NESTED.replace('return -1;', 'return -2;'));
    write('src/rank.ts', NESTED.replace('grade', 'rank'));
    git('add', '-A');
    git('commit', '-qm', 'change');
});
afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('what a review keeps in the local store', () => {
    it('keeps the change\'s pass once, never the base\'s, and says which pass is which', async () => {
        const said: string[] = [];
        vi.spyOn(console, 'error').mockImplementation((line: unknown) => { said.push(String(line)); });
        // Without the base pass first: what the change's pass alone keeps.
        await reviewChange({ cwd: repo, config: noBase, source: { mode: 'base', base: 'main' } });
        const alone = await stored();
        expect(alone.scans).toBe(1);
        expect(alone.findings).toBeGreaterThan(0);
        said.length = 0;
        const result = await reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' } });
        expect(result.preexisting).toBeGreaterThan(0);
        // With it, exactly as much again: the base's findings are never kept.
        expect(await stored()).toEqual({ scans: 2, findings: 2 * alone.findings, patterns: alone.patterns });
        const change = said.findIndex(line => /Change: checking 2 changed file\(s\)/.test(line));
        const base = said.findIndex(line => /Base [0-9a-f]{9}: the same checks on the base, to leave out what it already had \(nothing recorded\)/.test(line));
        expect(change).toBeGreaterThanOrEqual(0);
        expect(base).toBeGreaterThan(change);
        expect(said.filter(line => line.includes('Local memory: stored'))).toHaveLength(1);
    }, 60_000);

    it('keeps nothing for an independent review or one told not to record', async () => {
        await reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, trustedRef: git('rev-parse', 'main') });
        await reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, record: false });
        expect(await stored()).toEqual({ scans: 0, findings: 0, patterns: 0 });
    }, 60_000);
});
