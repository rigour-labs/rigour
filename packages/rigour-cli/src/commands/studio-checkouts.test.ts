import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changeNotes } from '@rigour-labs/core';
import { checkoutRoots } from './studio-checkouts.js';
import { studioMemory } from './studio-memory.js';
import { precisionsAcross } from './studio-progress.js';

let repo: string;
beforeEach(() => {
    repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'checkouts-')));
    execFileSync('git', ['init', '-q', repo]);
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
    fs.mkdirSync(path.join(repo, '.rigour'));
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('checkoutRoots', () => {
    it('lists each checkout once, however the folder is spelled', () => {
        const tree = path.join(repo, 'wt');
        execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', tree]);
        fs.mkdirSync(path.join(tree, '.rigour'));
        // git reports these folders with forward slashes; started from a trailing-slash path
        expect(checkoutRoots(repo + path.sep)).toEqual([repo, fs.realpathSync.native(tree)]);
    });

    it('shows the repository\'s memory once, and counts what its worktrees share once, wherever Studio was opened', () => {
        const tree = path.join(repo, 'wt');
        execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', tree]);
        changeNotes(tree, 'repo', notes => { notes.deploy = { value: 'Only from main.', timestamp: '2026-12-01T00:00:00.000Z' }; });
        for (const cwd of [repo, tree]) {
            expect(studioMemory(cwd)).toEqual({ memories: { deploy: { value: 'Only from main.', timestamp: '2026-12-01T00:00:00.000Z', source: 'project' } }, sources: ['project'] });
        }
        fs.writeFileSync(path.join(repo, '.rigour', 'check-outcomes.json'), JSON.stringify({ 'ast: Too long': { fixed: 1, dismissed: 0 } }));
        expect(precisionsAcross([repo, tree]).map(c => [c.check, c.fixed])).toEqual([['ast: Too long', 1]]);
    });
});
