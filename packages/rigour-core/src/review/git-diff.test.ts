import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { diffFromGit, DiffTooLargeError, git as readGit } from './git-diff.js';

const MB = 1024 * 1024;
let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const write = (file: string, text: string) => fs.writeFileSync(path.join(repo, file), text);

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'git-diff-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    write('a.ts', 'export const a = 1;\n');
    git('add', '-A');
    git('commit', '-qm', 'start');
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('a very large change', () => {
    it('of more than 64 MB is read', () => {
        write('fixtures.json', '"0123456789 0123456789 0123456789 0123456789 0123456789"\n'.repeat(1_250_000));
        git('add', '-A');
        expect(diffFromGit(repo, { mode: 'base', base: 'main' }).length).toBeGreaterThan(65 * MB);
    }, 60_000);

    it('past what Rigour reads says so, with what makes it large, and never that git is missing', () => {
        write('fixtures.json', '"0123456789"\n'.repeat(200_000));
        write('b.ts', 'export const b = 2;\n');
        git('add', '-A');
        const read = () => readGit(repo, ['diff', git('rev-parse', 'main')], MB);
        expect(read).toThrow(DiffTooLargeError);
        expect(read).toThrow(/too large to review: its diff is over 1 MB, 2 files, the largest fixtures\.json \(200000 lines\), b\.ts \(1 lines\)\. .*--base/);
        expect(read).not.toThrow(/not available/);
        expect(() => readGit(repo, ['ls-files', '--stage', '-z'], 10)).toThrow(/git ls-files listed more than Rigour reads/);
    });
});
