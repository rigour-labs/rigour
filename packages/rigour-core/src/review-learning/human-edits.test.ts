import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { briefTask } from '../brief/briefing.js';
import { answerQuestion } from '../person/answer.js';
import { openQuestions } from '../person/questions.js';
import { localStatePath } from '../utils/local-state.js';
import { wordCorrection, wordingRequest } from './corrections.js';
import { captureEditOf, captureHumanEdits, recordAfterAgentCommit, recordAgentWrites } from './human-edits.js';
import { decisionRows } from '../storage/team-review-decisions.js';
import { reviewRules } from '../rules/rule-check.js';
import { ConfigSchema } from '../types/index.js';
import { readLessons } from './lessons.js';
import { toolCallFile } from './open-calls.js';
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
    run(root, ['clone', '-q', '-c', 'core.autocrlf=false', bare, theirs]); // else every file is theirs on a Windows that converts line ends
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

    it('is found when the commit they amend names the agent', () => {
        agentWrites();
        git('commit', '-qam', 'agent\n\nCo-Authored-By: Claude <noreply@anthropic.com>');
        recordAfterAgentCommit(repo);
        write(FIXED);
        git('commit', '-qa', '--amend', '--no-edit');
        expect(captureHumanEdits(repo)).toBe(1);
    });

    it('is found after a rebase carried their commit onto a teammate\'s work', () => {
        teammatePushes('changed\n', 'other.txt');
        agentWrites();
        const earlier = new Date(Date.now() - 60_000).toISOString(); // the agent's commit is recorded a while after git made it
        run(repo, ['commit', '-qam', 'agent'], { GIT_AUTHOR_DATE: earlier, GIT_COMMITTER_DATE: earlier });
        recordAfterAgentCommit(repo);
        write(FIXED);
        git('commit', '-qam', 'page by id');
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

    it('an edit of the agent\'s that its hook has yet to record, and a person\'s is still found after a refused one', () => {
        agentWrites();
        captureEditOf(path.join(repo, FILE)); // the hook before the edit
        write(FIXED);
        none();
        const longAgo = new Date(Date.now() - 5 * 60_000);
        fs.utimesSync(path.join(repo, FILE), longAgo, longAgo);
        expect(captureHumanEdits(repo)).toBe(1);
    });

    it('what a command nobody saw the end of may have written, and what they change from there on is', () => {
        agentWrites();
        fs.mkdirSync(path.dirname(toolCallFile(repo, 'c1')), { recursive: true });
        fs.writeFileSync(toolCallFile(repo, 'c1'), String(Date.now() - 1000));
        write(FIXED);
        none();
        fs.rmSync(toolCallFile(repo, 'c1'));
        write(AGENT);
        expect(captureHumanEdits(repo)).toBe(1);
    });

    it('a secret they filled in: its file is never kept, and a changed credential never learned from', () => {
        write('.env.local\nconfig/keys.ts\n', '.gitignore');
        fs.mkdirSync(path.join(repo, 'config'));
        const key = ['sk', 'live', 'a1B2c3D4e5F6g7H8i9J0k1L2'].join('_');
        const files = ['.env', '.env.local', 'config/keys.ts', FILE];
        for (const file of files) write('export const STRIPE_KEY = "";\n', file);
        recordAgentWrites(repo, files);
        const kept = localStatePath(repo, 'agent-writes');
        expect(fs.readdirSync(kept)).toHaveLength(1);
        if (process.platform !== 'win32') expect(fs.statSync(path.join(kept, fs.readdirSync(kept)[0])).mode & 0o777).toBe(0o600);
        for (const file of files) write(`export const STRIPE_KEY = "${key}";\n`, file);
        none();
        expect(fs.readdirSync(kept)).toEqual([]);
    });

    it('a file outside the repository, and one an earlier version kept: never recorded, never a question, and the files beside it still are', () => {
        const outside = '../notes.ts';
        const other = path.join(root, 'other-repo');
        fs.mkdirSync(other);
        run(other, ['init', '-q']);
        const files = [outside, path.join(root, 'scratch.ts'), '../other-repo/job.ts', '.git/COMMIT_NOTES'];
        const at = (file: string) => path.resolve(repo, file);
        for (const file of [...files, FILE]) fs.writeFileSync(at(file), AGENT);
        recordAgentWrites(repo, [...files, FILE]);
        const kept = localStatePath(repo, 'agent-writes');
        const [record] = fs.readdirSync(kept);
        expect(fs.readdirSync(kept)).toHaveLength(1); // the repository's own, although git refuses to look at the others
        for (const [i, file] of files.entries()) fs.writeFileSync(path.join(kept, `earlier-${i}.json`), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(kept, record), 'utf8')), file }));
        for (const file of files) fs.writeFileSync(at(file), FIXED);
        none();
        expect(fs.readdirSync(kept)).toEqual([record]);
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

    it('shares only confirmed wording, stops a repeat in scope, and clears a repaired diff', async () => {
        const key = corrected();
        const proposal = 'Never call `unsafePage()`. Use `readPage(rows)` instead.';
        wordCorrection(repo, key, proposal);
        const rows = () => decisionRows(readLessons(repo), { cwd: repo, person: 'pat@example.com', repositoryId: 'jobs', salt: 'test' });
        const check = async () => reviewRules({ cwd: repo, config: ConfigSchema.parse({ version: 1 }), diff: git('diff', 'HEAD'), files: [FILE], own: true });
        write('export function job(rows) {\n  return unsafePage(rows);\n}\n');
        expect((await check()).failures).toHaveLength(0);
        answer(true);
        const [lesson] = readLessons(repo);
        expect(rows()).toMatchObject([{ kind: 'accepted', payload: { text: proposal } }]);
        expect(JSON.stringify(rows())).not.toMatch(/slice|10000|example\.com|src\/job/);
        expect(decisionRows([{ ...lesson, text: 'edited later' }], { cwd: repo, person: 'pat@example.com', repositoryId: 'jobs', salt: 'test' })).toHaveLength(0);
        expect((await check()).failures).toMatchObject([{ files: [FILE], line: 2, hint: expect.stringContaining('readPage(rows)') }]);
        expect(briefTask(repo, { files: [FILE], goal: 'readPage pagination', short: true }).items).toMatchObject([{ requirement: true }]);
        write(FIXED);
        expect((await check()).failures).toHaveLength(0);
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
