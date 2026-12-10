import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigSchema } from '../types/index.js';
import { reviewChange } from './review.js';

/**
 * `total_failures` (the report's findings on the changed files) once read as a mismatch with `failures` (5 against 0):
 * the difference is findings off the changed lines, advisory ones and file-level ones. Every one of them is counted
 * somewhere in the result, so the parts add up to the total.
 */
let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const branchy = (name: string) => `export function ${name}(x: number): number {\n${Array.from({ length: 12 }, (_, i) => `  if (x === ${i}) { return ${i}; }\n`).join('')}  return -1;\n}\n`;

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'review-counts-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    write('src/old.ts', branchy('legacy') + '\nexport const label = "a";\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feature');
});
afterEach(() => { fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

describe('the counts of a review', () => {
    it('add up: every finding in the total is blocking, advisory, file-level, context, muted, dismissed, unlocated or off the changed lines', async () => {
        // The change touches a line outside the old complex function, and adds a new one.
        write('src/old.ts', branchy('legacy') + '\nexport const label = "b";\n');
        write('src/fresh.ts', branchy('fresh'));
        git('add', '-A');
        git('commit', '-qm', 'change');
        const config = ConfigSchema.parse({ version: 1, review: { show_preexisting: true } });
        const r = await reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, record: false });
        expect(r.excludedOutsideChangedLines).toBeGreaterThan(0);
        expect(r.findings.length + r.advisory.length + r.fileFindings.length + r.contextFindings.length + r.muted + r.dismissed + r.unlocated + r.excludedOutsideChangedLines)
            .toBe(r.report!.failures.length);
    }, 60_000);
});
