/** The memory tools work on the one store every worktree of a repository shares, and answer with what the team approved. */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getRepositoryId, openDatabase } from '@rigour-labs/core';
import { handleForget, handleRemember } from './memory-handlers.js';
import { handleRecall } from './memory-recall.js';

const text = (result: { content: Array<{ text: string }> }) => result.content.map(c => c.text).join('\n');
let root: string;
let repo: string;
let linked: string;

beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'memory-worktrees-')));
    repo = path.join(root, 'repo');
    linked = path.join(root, 'linked');
    fs.mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args]);
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    git('worktree', 'add', '-q', '-b', 'side', linked);
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('the memory tools in a linked worktree', () => {
    it('remember, recall and forget what the main checkout does', async () => {
        await handleRemember(linked, 'deploy', 'Only deploy from main.');
        expect(text(await handleRecall(repo, { key: 'deploy' }))).toContain('Only deploy from main.');
        expect(text(await handleForget(repo, 'deploy'))).toContain('MEMORY DELETED');
        expect(text(await handleRecall(linked, { key: 'deploy' }))).toContain('NO MEMORY FOUND');
        expect(text(await handleForget(linked, 'deploy'))).toContain('Nothing to forget');
    });

    it('recall by key gives the team\'s approved value, with an agent\'s other value beside it, not confirmed', async () => {
        const db = (await openDatabase())!;
        await db.run(
            "INSERT INTO lessons (id, repository_id, visibility, state, kind, subject, evidence_json, confidence, source, created_at, updated_at) VALUES ('l1', ?, 'team', 'promoted', 'memory', 'units: Money is integer cents.', '{}', 0.5, 'test', 1, 1)",
            await getRepositoryId(repo),
        );
        await db.close();
        expect(text(await handleRecall(linked, { key: 'units' }))).toContain('RECALLED MEMORY [units] (approved by the team):\nMoney is integer cents.');
        await handleRemember(repo, 'units', 'Money is a float.');
        const both = text(await handleRecall(linked, { key: 'units' }));
        expect(both).toContain('(approved by the team):\nMoney is integer cents.');
        expect(both).toMatch(/not confirmed by a person \(\d{4}-.*\):\nMoney is a float\./);
        await handleRemember(repo, 'units', 'Money is integer cents.');
        expect(text(await handleRecall(linked, { key: 'units' }))).toContain('RECALLED MEMORY [units] (repo, approved by the team):');
    });

    it('shows what another worktree had under the key before the notes became one', async () => {
        const other = path.join(root, 'other');
        fs.mkdirSync(other);
        const git = (...args: string[]) => execFileSync('git', ['-C', other, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args]);
        git('init', '-q', '-b', 'main');
        git('commit', '-q', '--allow-empty', '-m', 'base');
        git('worktree', 'add', '-q', '-b', 'side', path.join(root, 'side'));
        const kept = (dir: string, value: string, timestamp: string) => {
            fs.mkdirSync(path.join(dir, 'rigour'), { recursive: true });
            fs.writeFileSync(path.join(dir, 'rigour', 'memory.json'), JSON.stringify({ memories: { zone: { value, timestamp } } }));
        };
        kept(path.join(other, '.git'), 'Dates are UTC.', '2026-12-01T00:00:00.000Z');
        kept(path.join(other, '.git', 'worktrees', 'side'), 'Dates are local.', '2026-01-01T00:00:00.000Z');
        const recalled = text(await handleRecall(other, { key: 'zone' }));
        expect(recalled).toContain('(repo):\nDates are UTC.');
        expect(recalled).toContain('Saved earlier under this key in another worktree:\n- Dates are local. (2026-01-01T00:00:00.000Z)');
    });
});
