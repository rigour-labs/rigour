import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pushedCredentialLines, pushedCredentials } from './push-history.js';

// Built at run time: no credential-shaped literal is kept in the repository.
const KEY = 'AKIA' + 'Z9X8C7V6B5N4M3L2';

describe('the commits a push sends, each read for credentials', () => {
    let repo: string;
    let remote: string;
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
    const commit = (message: string, files: Record<string, string | null>) => {
        for (const [rel, body] of Object.entries(files)) {
            const file = path.join(repo, rel);
            if (body === null) fs.rmSync(file);
            else {
                fs.mkdirSync(path.dirname(file), { recursive: true });
                fs.writeFileSync(file, body);
            }
        }
        git('add', '-A');
        git('commit', '-qm', message);
        return git('rev-parse', 'HEAD');
    };

    beforeEach(() => {
        repo = fs.mkdtempSync(path.join(os.tmpdir(), 'push-history-'));
        remote = fs.mkdtempSync(path.join(os.tmpdir(), 'push-history-remote-'));
        execFileSync('git', ['init', '-q', '--bare', remote]);
        git('init', '-q', '-b', 'main');
        git('config', 'user.email', 't@example.com');
        git('config', 'user.name', 't');
        git('config', 'commit.gpgsign', 'false');
        git('remote', 'add', 'origin', remote);
        commit('init', { 'src/a.ts': 'export const a = 1;\n' });
        git('push', '-q', 'origin', 'main');
    });
    afterEach(() => {
        for (const dir of [repo, remote]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });

    it('finds a key one commit adds and a later commit removes, by the commit that added it', () => {
        const added = commit('add k', { 'src/k.ts': `const x = 1;\nexport const k = '${KEY}';\n` });
        commit('remove k', { 'src/k.ts': null });
        const result = pushedCredentials(repo);
        expect(result).toMatchObject({ checked: 2, unchecked: 0 });
        expect(result.found).toEqual([expect.objectContaining({ commit: added, subject: 'add k', file: 'src/k.ts', line: 2, root: false })]);
        const { lines, help } = pushedCredentialLines(result.found);
        expect(lines[0]).toBe(`- [CRITICAL] commit ${added.slice(0, 7)} ("add k") adds a credential: src/k.ts:2 Cloud or payment provider key (AWS access key, Stripe live key)`);
        expect(help).toContain(`git rebase -i ${added.slice(0, 7)}~1`);
    });

    it('reads only what the remote does not have: a key already pushed is not this push\'s', () => {
        commit('add k', { 'src/k.ts': `export const k = '${KEY}';\n` });
        git('push', '-q', 'origin', 'main');
        commit('more', { 'src/a.ts': 'export const a = 2;\n' });
        expect(pushedCredentials(repo).found).toEqual([]);
        // git's pre-push names the remote's commit: it is excluded even before a fetch updates the remote-tracking ref.
        const pushedTip = git('rev-parse', 'HEAD~1');
        git('update-ref', '-d', 'refs/remotes/origin/main');
        expect(pushedCredentials(repo, { tips: ['HEAD'], exclude: [pushedTip, '0123456789abcdef0123456789abcdef01234567'] }).found).toEqual([]);
        expect(pushedCredentials(repo, { tips: ['HEAD'], exclude: [] }).found).toHaveLength(1); // no remote ref left: the whole history
    });

    it('passes over the files the review passes over, and a commit that only deletes a key', () => {
        commit('fixture', { 'test/fixtures/k.ts': `export const k = '${KEY}';\n`, 'docs/k.md': `${KEY}\n` });
        commit('drop fixture', { 'test/fixtures/k.ts': null });
        expect(pushedCredentials(repo).found).toEqual([]);
    });

    it('reads a merge for what it adds beyond its parents, never for what it merges', () => {
        git('checkout', '-qb', 'side');
        commit('side', { 'src/b.ts': 'export const b = 1;\n' });
        git('checkout', '-q', 'main');
        commit('main', { 'src/c.ts': 'export const c = 1;\n' });
        git('merge', '-q', '--no-ff', '--no-commit', 'side');
        fs.writeFileSync(path.join(repo, 'src/b.ts'), `export const b = '${KEY}';\n`); // added in the merge itself
        git('add', '-A');
        git('commit', '-qm', 'merge side');
        const found = pushedCredentials(repo).found;
        expect(found).toEqual([expect.objectContaining({ subject: 'merge side', file: 'src/b.ts', line: 1 })]);
    });

    it('stops at the newest commits of a long first push, and says how many it did not read', () => {
        commit('one', { 'src/a.ts': 'export const a = 3;\n' });
        commit('two', { 'src/a.ts': 'export const a = 4;\n' });
        expect(pushedCredentials(repo, { tips: ['HEAD'], exclude: [] }, 1)).toMatchObject({ checked: 1, unchecked: 1 });
    });

    it("counts the file's own line numbers across a commit's hunks, and passes over removed lines", () => {
        commit('base', { 'src/k.ts': Array.from({ length: 12 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n' });
        git('push', '-q', 'origin', 'main');
        const lines = fs.readFileSync(path.join(repo, 'src/k.ts'), 'utf8').split('\n');
        lines[1] = `export const k1 = '${KEY}';`; // replaces line 2
        lines.splice(10, 0, `export const k2 = '${KEY}';`); // a new line 11, in a hunk of its own
        commit('two keys', { 'src/k.ts': lines.join('\n') });
        expect(pushedCredentials(repo).found.map(found => found.line)).toEqual([2, 11]);
        commit('drop them', { 'src/k.ts': Array.from({ length: 12 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n' });
        expect(pushedCredentials(repo).found.map(found => found.subject)).toEqual(['two keys', 'two keys']); // a removal adds nothing
    });

    it('fails when git cannot list the pushed commits: the caller fails closed', () => {
        expect(() => pushedCredentials(repo, { tips: ['no-such-ref'], exclude: [] })).toThrow(/git rev-list failed/);
    });
});
