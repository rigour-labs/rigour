/** Doctor says where the memory is, the same from every worktree, and that the team's word did not arrive. */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeNotes, fetchTeamKnowledge, sharedFile } from '@rigour-labs/core';
import { printMemory } from './doctor-memory.js';

let root: string;
let repo: string;
const said = (cwd: string) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    printMemory(cwd);
    const text = log.mock.calls.map(call => String(call[0])).join('\n').replace(/\u001b\[\d+m/g, '');
    log.mockRestore();
    return text;
};

beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-memory-')));
    repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args]);
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    git('worktree', 'add', '-q', '-b', 'side', path.join(root, 'linked'));
});
afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('doctor on memory', () => {
    it('counts what a brief can use and says where it is kept, the same from a linked worktree', () => {
        changeNotes(repo, 'repo', notes => {
            notes.retry = { value: 'Wrap calls in withRetry.', timestamp: '2026-12-01T00:00:00.000Z' };
            notes.state = { value: '{"step": 2}', timestamp: '2026-12-01T00:00:00.000Z' };
        });
        const lessons = sharedFile(repo, path.join('.rigour', 'review-lessons.json'));
        fs.mkdirSync(path.dirname(lessons));
        fs.writeFileSync(lessons, JSON.stringify({ lessons: ['verified', 'rejected', 'candidate', 'candidate'].map((state, i) => ({ id: `l${i}`, text: 't', file: 'a.ts', symbols: [], state, evidence: [], createdAt: '', updatedAt: '' })) }));
        const text = said(path.join(root, 'linked'));
        expect(text).toContain(`1 saved note for this repository, in every worktree of it ${path.join(repo, '.git', 'rigour', 'memory.json')}`);
        expect(text).toContain(`1 lesson, 1 point settled against, 2 candidates waiting for a person ${lessons}`);
        expect(text).toContain('0 notes approved by the team or by a person here');
        expect(text).toBe(said(repo));
    });

    it('says when and why the team database could not be reached', async () => {
        for (const [name, value] of Object.entries({ RIGOUR_ORGANIZATION_ID: 'o', RIGOUR_TEAM_ID: 't', RIGOUR_ACTOR_ID: 'a', RIGOUR_TEAM_DATABASE_URL: 'postgres://a@127.0.0.1:1/team' })) vi.stubEnv(name, value);
        await fetchTeamKnowledge(repo);
        expect(said(repo)).toMatch(/⚠ The team's knowledge could not be fetched at \d{4}-.*ECONNREFUSED/);
    });
});
