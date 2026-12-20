import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractFixTrees } from './git-trees.js';
import { learnFromFileChange } from './learn.js';

/** Each test gets its own temporary directory, so the folders it leaves (or not) are its own to count. */
let tmp: string;
let repo: string;
// os.tmpdir() reads TMPDIR on POSIX and TEMP/TMP on Windows: point all three at the test's folder.
const TEMP_VARS = ['TMPDIR', 'TEMP', 'TMP'] as const;
const saved: Record<string, string | undefined> = { PATH: process.env.PATH, ...Object.fromEntries(TEMP_VARS.map(name => [name, process.env[name]])) };
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const leftovers = () => fs.readdirSync(tmp).filter(name => name.startsWith('rigour-learn-'));

beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-trees-test-')));
    repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo);
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1;\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 2;\n');
    git('commit', '-qam', 'fix');
    for (const name of TEMP_VARS) process.env[name] = tmp;
});
afterEach(() => {
    process.env.PATH = saved.PATH;
    for (const name of TEMP_VARS) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
    }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('the trees of a fix, unpacked into a temporary folder', () => {
    it('are removed by dispose()', () => {
        const trees = extractFixTrees(repo, 'HEAD');
        // git may check out CRLF on Windows (core.autocrlf): the content is what matters.
        const read = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
        expect(read(path.join(trees.beforeDir, 'a.ts'))).toBe('export const a = 1;\n');
        expect(read(path.join(trees.afterDir, 'a.ts'))).toBe('export const a = 2;\n');
        expect(leftovers()).toHaveLength(1);
        trees.dispose();
        expect(leftovers()).toEqual([]);
    });

    // A PATH of one symlinked git is a POSIX arrangement; the cleanup under test is the same on Windows.
    it.skipIf(process.platform === 'win32')('leave nothing behind when unpacking fails', () => {
        // tar is not on the PATH, so the first unpack throws after the folder was made; git still runs.
        const bin = path.join(tmp, 'bin');
        fs.mkdirSync(bin);
        fs.symlinkSync(execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), path.join(bin, 'git'));
        process.env.PATH = bin;
        expect(() => extractFixTrees(repo, 'HEAD')).toThrow();
        process.env.PATH = saved.PATH;
        expect(leftovers()).toEqual([]);
    });

    it('from one file before and after leave nothing behind, learned or not', async () => {
        await learnFromFileChange(repo, 'a.ts', 'export const a = 1;\n', 'export const a = 2;\n');
        expect(leftovers()).toEqual([]);
    });
});

describe('a commit with no fix to read', () => {
    it('says in one line that the commit is not found', () => {
        expect(() => extractFixTrees(repo, 'deadbeef')).toThrow(/^deadbeef: commit not found in this repository/);
        expect(leftovers()).toEqual([]);
    });

    it('says a root commit has no parent to compare with', () => {
        const root = git('rev-list', '--max-parents=0', 'HEAD');
        expect(() => extractFixTrees(repo, root)).toThrow(`${root} is a root commit: it has no parent to compare with`);
        expect(leftovers()).toEqual([]);
    });
});
