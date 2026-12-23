import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { briefTask } from '../brief/briefing.js';
import { answerQuestion } from '../person/answer.js';
import { openQuestions } from '../person/questions.js';
import { wordCorrection, wordingRequest } from './corrections.js';
import { captureHumanEdits, recordAfterAgentCommit, recordAgentWrites } from './human-edits.js';
import { readLessons } from './lessons.js';
import { describeLesson, lessonView } from './team-lessons.js';

const FILE = 'src/job.ts';
const BASE = 'export function job(rows) {\n  return rows.map(r => r.id);\n}\n';
const AGENT = 'export function job(rows) {\n  return rows.slice(0, 10000).map(r => r.id);\n}\n';
const FIXED = 'export function job(rows, after) {\n  return rows.filter(r => r.id > after).slice(0, 500).map(r => r.id);\n}\n';

let root: string;
let repo: string;
const run = (cwd: string, args: string[], env: Record<string, string> = {}) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, ...env } }).trim();
const git = (...args: string[]) => run(repo, args);
const write = (body: string, file = FILE, cwd = repo) => fs.writeFileSync(path.join(cwd, file), body);
const identity = (cwd: string, name: string) => {
    for (const [key, value] of [['user.email', `${name.toLowerCase()}@example.com`], ['user.name', name], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) run(cwd, ['config', key, value]);
};
/** The agent writes the file; what happens next is each test's. */
const agentWrites = (body = AGENT) => { write(body); recordAgentWrites(repo, [FILE]); };
const waiting = () => wordingRequest(repo, 's1', true);

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'human-edits-'));
    repo = path.join(root, 'repo');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    git('init', '-q', '-b', 'main');
    identity(repo, 'Pat');
    write(BASE);
    write('other\n', 'other.txt');
    git('add', '-A');
    git('commit', '-qm', 'base');
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

/** A teammate's clone, and what they push. */
function teammatePushes(body: string, file = FILE): void {
    const bare = path.join(root, 'origin.git');
    const theirs = path.join(root, 'theirs');
    if (!fs.existsSync(bare)) {
        run(root, ['clone', '-q', '--bare', repo, bare]);
        git('remote', 'add', 'origin', bare);
        git('fetch', '-q');
        git('branch', '-q', '-u', 'origin/main');
    }
    run(root, ['clone', '-q', bare, theirs]);
    identity(theirs, 'Sam');
    write(body, file, theirs);
    run(theirs, ['commit', '-qam', 'theirs']);
    run(theirs, ['push', '-q']);
}

describe('a person\'s change to what the agent wrote', () => {
    it('is found once, uncommitted', () => {
        agentWrites();
        write(FIXED);
        expect(captureHumanEdits(repo)).toBe(1);
        expect(captureHumanEdits(repo)).toBe(0);
        expect(readLessons(repo)).toEqual([]);
        expect(waiting()).toContain('+  return rows.filter(r => r.id > after).slice(0, 500).map(r => r.id);');
    });

    it('is found when they commit it before the agent stops', () => {
        agentWrites();
        write(FIXED);
        git('commit', '-qam', 'page by id');
        expect(captureHumanEdits(repo)).toBe(1);
    });

    it('is found when they amend the agent\'s commit with it', () => {
        agentWrites();
        git('commit', '-qam', 'agent');
        recordAfterAgentCommit(repo);
        write(FIXED);
        git('commit', '-qa', '--amend', '--no-edit');
        expect(captureHumanEdits(repo)).toBe(1);
    });

    it('is found after a rebase carried their commit onto a teammate\'s work', () => {
        agentWrites();
        git('commit', '-qam', 'agent');
        recordAfterAgentCommit(repo);
        write(FIXED);
        git('commit', '-qam', 'page by id');
        teammatePushes('changed\n', 'other.txt');
        git('pull', '-q', '--rebase');
        expect(captureHumanEdits(repo)).toBe(1);
    });

    it('is found on a branch they made to commit it on', () => {
        agentWrites();
        git('checkout', '-q', '-b', 'fix');
        write(FIXED);
        git('commit', '-qam', 'page by id');
        expect(captureHumanEdits(repo)).toBe(1);
    });

    it('is taken before the agent writes the file again', () => {
        agentWrites();
        write(FIXED);
        expect(captureHumanEdits(repo, 'src/other.ts')).toBe(0);
        expect(captureHumanEdits(repo, FILE)).toBe(1);
        agentWrites();
        expect(captureHumanEdits(repo)).toBe(0);
    });
});

describe('what is not a person\'s correction', () => {
    const none = () => { expect(captureHumanEdits(repo)).toBe(0); expect(waiting()).toBe(''); };

    it('the agent committing its own work', () => {
        agentWrites();
        git('commit', '-qam', 'agent');
        none();
    });

    it('what a commit hook changed in the agent\'s commit', () => {
        agentWrites();
        fs.writeFileSync(path.join(repo, '.git/hooks/pre-commit'), '#!/bin/sh\nsed -i.bak "s/10000/9999/" src/job.ts && rm src/job.ts.bak && git add src/job.ts\n', { mode: 0o755 });
        git('commit', '-qam', 'agent');
        expect(fs.readFileSync(path.join(repo, FILE), 'utf8')).toContain('9999');
        recordAfterAgentCommit(repo);
        none();
    });

    it('a commit that names an agent, one with no hooks of Rigour\'s', () => {
        agentWrites();
        write(FIXED);
        git('commit', '-qam', 'page by id\n\nCo-Authored-By: Codex <noreply@openai.com>');
        none();
    });

    it('a formatter, committed or not, and a changed comment', () => {
        agentWrites();
        write('// Jobs, newest first.\nexport function job(rows) {\n    return rows\n        .slice(0, 10000)\n        .map((r) => r.id)\n}\n');
        none();
        agentWrites();
        write('export function job(rows) { return rows.slice(0, 10000).map(r => r.id) }\n');
        git('commit', '-qam', 'format');
        none();
    });

    it.each(['fast-forward', 'merge', 'rebase'])('a teammate\'s change that a pull brought (%s)', how => {
        agentWrites();
        if (how === 'fast-forward') git('checkout', '-q', '--', FILE);
        else git('commit', '-qam', 'agent');
        if (how === 'fast-forward') recordAgentWrites(repo, [FILE]);
        else recordAfterAgentCommit(repo);
        const theirs = how === 'fast-forward' ? FIXED : `${BASE}export const theirs = 1;\n`;
        teammatePushes(theirs);
        git('pull', '-q', how === 'rebase' ? '--rebase' : '--no-rebase', '--no-edit');
        expect(fs.readFileSync(path.join(repo, FILE), 'utf8')).not.toBe(AGENT);
        none();
    });

    it('their own commit from another machine', () => {
        recordAgentWrites(repo, [FILE]);
        teammatePushes('changed\n', 'other.txt');
        const theirs = path.join(root, 'theirs');
        identity(theirs, 'Pat');
        write(FIXED, FILE, theirs);
        run(theirs, ['commit', '-qam', 'from home']);
        run(theirs, ['push', '-q']);
        git('pull', '-q', '--ff-only');
        none();
    });

    it('another branch\'s version, and the work is still the agent\'s when they come back', () => {
        git('branch', 'old');
        agentWrites();
        git('commit', '-qam', 'agent');
        recordAfterAgentCommit(repo);
        git('checkout', '-q', 'old');
        write(FIXED);
        git('commit', '-qam', 'their own work on another branch');
        none();
        git('checkout', '-q', 'main');
        none();
        write(FIXED);
        expect(captureHumanEdits(repo)).toBe(1);
    });

    it('a cherry-pick of someone\'s commit', () => {
        git('checkout', '-q', '-b', 'theirs');
        write(FIXED);
        run(repo, ['commit', '-qam', 'theirs'], { GIT_AUTHOR_EMAIL: 'sam@example.com', GIT_AUTHOR_NAME: 'Sam' });
        git('checkout', '-q', 'main');
        recordAgentWrites(repo, [FILE]);
        git('cherry-pick', 'theirs');
        none();
    });

    it('the agent\'s work in a stash, and it is still compared once it is back', () => {
        agentWrites();
        git('stash');
        none();
        git('stash', 'pop');
        none();
        write(FIXED);
        expect(captureHumanEdits(repo)).toBe(1);
    });

    it('the agent\'s work thrown away', () => {
        agentWrites();
        git('checkout', '-q', '--', FILE);
        none();
    });
});

describe('a correction on its way to a lesson', () => {
    const corrected = () => { agentWrites(); write(FIXED); captureHumanEdits(repo); return /edit-[0-9a-f]{12}/.exec(waiting())![0]; };
    const answer = (yes: boolean) => answerQuestion(repo, openQuestions(repo)[0].id, { answer: yes ? 'yes' : 'no', by: 'pat@example.com', via: 'studio' });
    const today = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

    it('is worded by the agent, asked with the evidence, and a yes credits the person and the day', () => {
        const key = corrected();
        expect(waiting()).toBe(''); // the agent is asked once
        expect(() => wordCorrection(repo, key, 'page')).toThrow(/one sentence/);
        wordCorrection(repo, key, 'Page with a cursor, never one large `slice`.');
        expect(openQuestions(repo)).toEqual([expect.objectContaining({
            kind: 'lesson', key, proposal: 'Page with a cursor, never one large `slice`.', ask: expect.stringContaining('Page with a cursor'),
            evidence: expect.arrayContaining(['-  return rows.slice(0, 10000).map(r => r.id);', '+  return rows.filter(r => r.id > after).slice(0, 500).map(r => r.id);']),
        })]);
        expect(readLessons(repo)).toEqual([]);
        expect(answer(true).did).toContain('Page with a cursor');
        const [lesson] = readLessons(repo);
        expect(lesson).toMatchObject({ text: 'Page with a cursor, never one large `slice`.', file: FILE, state: 'verified', promotedBy: 'correction', evidence: [{ kind: 'correction', author: 'pat@example.com', name: 'Pat' }] });
        expect(describeLesson(lessonView(lesson))).toBe(`${FILE}: Page with a cursor, never one large \`slice\`. (Pat's correction, ${today})`);
        const brief = briefTask(repo, { files: [FILE], goal: 'page the job', session: 's' });
        expect(brief.items.find(i => i.kind === 'lesson')).toMatchObject({ cite: `Pat's correction, ${today}` });
    });

    it('is asked as it is when no agent worded it by the next session', () => {
        corrected();
        expect(openQuestions(repo)).toEqual([]);
        expect(wordingRequest(repo, 's2', true)).toBe('');
        expect(openQuestions(repo)[0]).toMatchObject({ kind: 'lesson', ask: expect.stringContaining('do it your way') });
        answer(true);
        expect(readLessons(repo)[0].text).toContain('a person changed what the agent wrote');
    });

    it('is asked as it is at once where the agent is not held', () => {
        agentWrites(); write(FIXED); captureHumanEdits(repo);
        expect(wordingRequest(repo, 's1', false)).toBe('');
        expect(openQuestions(repo)).toHaveLength(1);
    });

    it('is never asked again after a no', () => {
        corrected();
        wordingRequest(repo, 's2', true);
        answer(false);
        expect(readLessons(repo)).toEqual([]);
        agentWrites(); write(FIXED);
        expect(captureHumanEdits(repo)).toBe(0);
        expect(openQuestions(repo)).toEqual([]);
    });

    it('one kept before Rigour asked names no pull request', () => {
        const old = { id: 'aaaaaaaaaaaa', text: 'In src/job.ts, a person changed what the agent wrote', file: FILE, symbols: [], state: 'verified', promotedBy: 'correction', createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
            evidence: [{ kind: 'correction', pr: 0, comment: 'edit-old', author: 'lead@acme', at: '2026-12-01T10:00:00Z' }] };
        fs.mkdirSync(path.join(repo, '.rigour'), { recursive: true });
        fs.writeFileSync(path.join(repo, '.rigour/review-lessons.json'), JSON.stringify({ version: 1, lessons: [old] }));
        const item = briefTask(repo, { files: [FILE], goal: 'x', session: 's' }).items.find(i => i.kind === 'lesson');
        expect(item?.cite).toBe('a correction, Dec 1');
    });
});
