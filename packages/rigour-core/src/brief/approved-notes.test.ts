/** What the team approved reaches the briefing from this machine's store, marked as the team's word, never twice. */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { changeNotes } from '../memory/store.js';
import { openDatabase } from '../storage/db.js';
import { approvedNotes } from '../storage/approved-notes.js';
import { getRepositoryId, transitionLesson } from '../storage/lessons.js';
import { briefingText, buildBriefing, buildFileBriefing, fileBriefingText } from './briefing.js';

let root: string;
let repo: string;
let linked: string;
const approve = async (subject: string, more: { repository?: string; kind?: string; state?: string; at?: number } = {}) => {
    const db = (await openDatabase())!;
    const id = `lesson-${Math.random().toString(36).slice(2)}`;
    await db.run(
        `INSERT INTO lessons (id, repository_id, visibility, state, kind, subject, evidence_json, confidence, source, created_at, updated_at) VALUES (?, ?, 'team', ?, ?, ?, '{}', 0.5, 'test', 1, ?)`,
        id, more.repository ?? await getRepositoryId(repo), more.state ?? 'promoted', more.kind ?? 'memory', subject, more.at ?? Date.parse('2026-12-20T10:00:00.000Z'),
    );
    await db.close();
    return id;
};
const save = (key: string, value: string) => changeNotes(repo, 'repo', notes => { notes[key] = { value, timestamp: '2026-12-01T10:00:00.000Z' }; });

beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'approved-')));
    repo = path.join(root, 'repo');
    linked = path.join(root, 'linked');
    fs.mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args]);
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    git('worktree', 'add', '-q', '-b', 'side', linked);
});
beforeEach(async () => {
    const db = (await openDatabase())!;
    await db.run('DELETE FROM lessons');
    await db.close();
    changeNotes(repo, 'repo', notes => { for (const key of Object.keys(notes)) delete notes[key]; });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('notes the team approved', () => {
    it('are given for the task and before an edit, as the team\'s word, in every worktree', async () => {
        await approve('retry_policy: Wrap outbound HTTP calls in withRetry from lib/net; never hand-roll backoff.');
        await approve('money_units: Store money as integer cents.');
        for (const cwd of [repo, linked]) {
            const text = briefingText(buildBriefing(cwd, { goal: 'add retries with backoff to the http client' }));
            expect(text).toContain('1. [approved] Wrap outbound HTTP calls in withRetry from lib/net; never hand-roll backoff. ("retry_policy", approved by the team on 2026-12-20)');
            expect(text).toContain('Other saved notes, by title: `money_units` (approved).');
            expect(fileBriefingText(buildFileBriefing(cwd, 'src/a.ts', { written: 'withRetry(load)' }))).toContain('1. [approved] Wrap outbound');
        }
    });

    it('take the place of the agent\'s own copy, and of another value an agent saved under the same key', async () => {
        await approve('retry_policy: Wrap outbound HTTP calls in withRetry.');
        await approve('queue: src/jobs/ runs on two machines at once.');
        save('retry_policy', 'Wrap outbound HTTP calls in withRetry.');
        save('queue', 'src/jobs/ runs on one machine.');
        const items = buildBriefing(repo, { goal: 'retry outbound http calls', files: ['src/jobs/sweep.ts'] }).items;
        expect(items.map(i => [i.kind, i.text])).toEqual([
            ['approved', 'Wrap outbound HTTP calls in withRetry.'],
            ['approved', 'src/jobs/ runs on two machines at once.'],
            ['note', 'Other saved notes, by title: `queue`. Read one that fits this task with rigour_recall (key).'],
        ]);
    });

    it('come before agents\' notes, three at most, and only a person\'s yes counts: a candidate, a validated or another repository\'s one stays out', async () => {
        for (let i = 0; i < 5; i++) await approve(`retry_${i}: Retry the partner job with backoff, variant ${i}.`);
        save('own', 'Retry the partner job with a queue.');
        const kinds = buildBriefing(repo, { goal: 'retry the partner job' }).items.map(i => i.kind);
        expect(kinds).toEqual(['approved', 'approved', 'approved', 'note', 'note']);
        const db = (await openDatabase())!;
        await db.run('DELETE FROM lessons');
        await db.close();
        await approve('a: Retry the partner job, a candidate.', { state: 'candidate' });
        await approve('b: Retry the partner job, validated.', { state: 'validated' });
        await approve('c: Retry the partner job, elsewhere.', { repository: 'another' });
        await approve(`d: Retry the partner job with ${['AKIA', 'IOSFODNN7', 'ABCDEFG'].join('')}`);
        expect(approvedNotes(repo).map(n => n.key)).toEqual(['d']);
        expect(buildBriefing(repo, { goal: 'retry the partner job' }).items.map(i => i.kind)).toEqual(['note']);
        const taken = await approve('e: Retry the partner job once.');
        expect(approvedNotes(repo)).toHaveLength(2);
        await transitionLesson(taken, 'rejected');
        expect(approvedNotes(repo)).toHaveLength(1);
    });
});
