import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { readLedger } from '@rigour-labs/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reviewAckCommand, reviewExportCommand, reviewImportCommand } from './review-task.js';

let root: string;
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-import-'));
    const repo = path.join(root, 'first');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    git(repo, 'init', '-q', '-b', 'feat/orders');
    fs.writeFileSync(path.join(repo, 'src/orders.ts'), 'export function save(order: string) {\n  return order.trim();\n}\n');
    git(repo, 'add', '-A');
    git(repo, '-c', 'user.email=dev-a@example.com', '-c', 'user.name=dev-a', 'commit', '-qm', 'save');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('rigour review-export --bundle and review-import', () => {
    it('carries an ack from one clone to a fresh one through a file', async () => {
        const first = path.join(root, 'first');
        reviewAckCommand(first, 'src/orders.ts', 'save', { verdict: 'no_issue', note: 'checked the trim is safe' });
        const file = path.join(root, 'cache', 'review-state.json');
        await reviewExportCommand(first, { bundle: file });
        const second = path.join(root, 'second');
        execFileSync('git', ['clone', '-q', first, second]);
        expect(await reviewImportCommand(second, file)).toBe(0);
        expect(readLedger(second).map(e => [e.function, e.verdict])).toEqual([['save', 'no_issue']]);
    });

    it('a missing file is an error unless --if-present (the first run on a pull request)', async () => {
        const first = path.join(root, 'first');
        expect(await reviewImportCommand(first, 'nope.json', { ifPresent: true })).toBe(0);
        expect(await reviewImportCommand(first, 'nope.json')).toBe(2);
        fs.writeFileSync(path.join(first, 'bad.json'), '{"kind":"other"}');
        expect(await reviewImportCommand(first, 'bad.json')).toBe(2);
        expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toMatch(/Not imported: not a Rigour review state file/);
    });
});
