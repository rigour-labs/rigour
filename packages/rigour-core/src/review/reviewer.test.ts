import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../types/index.js';
import { everyPoint, reviewerBlocks, runReviewer, type Exec, type ReviewerResult } from './reviewer.js';
import { dismissReviewerFinding } from './reviewer/context.js';
import { reviewStatus } from './reviewer/background.js';
import { selectReviewers, vendorsOf } from './reviewer/adapters.js';
import { account, attachServedRules, carryResolved, changedLinesOf, checkoutSearch, checkoutVerifier, mergeVerdicts, parseVerdict, type LabelledPoint, type PriorPoint, type Verdict } from './reviewer/verdict.js';
import { recordIntact, recordLines } from './reviewer/record.js';
import { BASELINE_MIN_SINGLES, ledger, passLimit } from './reviewer/orchestrator.js';
import { VerdictStore } from './reviewer/store.js';
import { readThread } from '../task/thread.js';

let repo: string;
// Coverage (reviewer/coverage.ts) is tested on its own below: these judges answer a fixed verdict with no functions list.
const config = ConfigSchema.parse({ version: 1, review: { coverage: false, github_account: 'reviewer-account', reviewer: { enabled: true, reviewers: ['claude', 'cursor'] } } });
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
/** The Claude Code the fakes report: one whose isolation is verified (an older one is never run). */
const CURRENT_CLAUDE = '2.1.332 (Claude Code)';

const PR = { number: 42, state: 'OPEN', isDraft: false, author: { login: 'author' }, body: 'Every read is bounded at both ends.' };
const REVIEWS = [
    { id: 1, user: { login: 'ci-bot', type: 'Bot' }, body: 'automated', state: 'COMMENTED', submitted_at: '2026-10-01', commit_id: 'aaaaaaaaa' },
    { id: 2, user: { login: 'author', type: 'User' }, body: 'self note', state: 'COMMENTED', submitted_at: '2026-10-02', commit_id: 'aaaaaaaaa' },
    { id: 3, user: { login: 'senior', type: 'User' }, body: 'Two blocking points.', state: 'CHANGES_REQUESTED', submitted_at: '2026-10-03', commit_id: 'aaaaaaaaa' },
];
const INLINE = [{ id: 7, user: { login: 'senior', type: 'User' }, path: 'src/job.ts', line: 12, body: 'Check the lock before the first read.', created_at: '2026-10-03', updated_at: '2026-10-03' }];

const EMPTY = { prior_points: [{ point: 'lock before read', severity: 'blocking', resolved: true, evidence: 'a.ts:1' }], redundant: [], reads: [], scans: [], merge_impact: [], findings: [], carried: [], resolved_previous: [] };

interface Seen { prompts: string[]; files: Record<string, string>; ghArgs: string[][]; ran: string[]; args?: string[][]; unset?: Array<string[] | undefined>; env?: Array<Record<string, string> | undefined>; ghToken?: string; installed?: string[]; versions?: Record<string, string> }

/** Real git; scripted gh; agent CLIs that record what they were shown and answer `answer` (a function of the reviewer's name). */
function fakes(answer: (reviewer: string) => string | { exitCode: number; stdout: string; stderr: string }, seen: Seen, pr: typeof PR | null = PR): Exec {
    return async (command, args, options) => {
        if (command === 'git') {
            try {
                return { exitCode: 0, stdout: execFileSync('git', args, { cwd: options.cwd, encoding: 'utf8' }), stderr: '' };
            } catch (error: any) {
                return { exitCode: 1, stdout: '', stderr: String(error.message) };
            }
        }
        if (command === 'gh') {
            seen.ghArgs.push(args);
            if (args[0] === 'auth') return { exitCode: 0, stdout: 'token-for-account\n', stderr: '' };
            seen.ghToken = options.env?.GH_TOKEN;
            if (args[0] === 'pr') return pr ? { exitCode: 0, stdout: JSON.stringify(pr), stderr: '' } : { exitCode: 1, stdout: '', stderr: 'no pull requests found for branch "feature"' };
            if (args[1].endsWith('/reviews')) return { exitCode: 0, stdout: JSON.stringify(REVIEWS), stderr: '' };
            if (args[1].endsWith('/comments')) return { exitCode: 0, stdout: JSON.stringify(INLINE), stderr: '' };
            return { exitCode: 1, stdout: '', stderr: 'unexpected gh call' };
        }
        const binary = path.basename(command).replace(/\.(cmd|exe)$/, '');
        if (args[0] === '--version') return (seen.installed ?? ['claude', 'cursor-agent']).includes(binary) ? { exitCode: 0, stdout: `${seen.versions ? seen.versions[command] ?? '1.0.0' : binary === 'claude' ? CURRENT_CLAUDE : '1.0.0'}\n`, stderr: '' } : { exitCode: 127, stdout: '', stderr: 'not found' };
        seen.ran.push(command);
        (seen.args ??= []).push(args);
        (seen.unset ??= []).push(options.unset);
        (seen.env ??= []).push(options.env);
        const name = binary === 'claude' ? 'claude' : binary === 'cursor-agent' ? 'cursor' : 'codex';
        const prompt = binary === 'claude' ? args[args.indexOf('-p') + 1] : args[args.length - 1];
        seen.prompts.push(prompt);
        // Paths as the prompt names them, on either separator (Windows writes `D:\...`).
        for (const match of prompt.matchAll(/(\S+(?:previous-reviews\.md|pr-description\.md|full\.diff|hints\.txt|previous-open\.json|delta\.diff|previous-resolved\.json|team-knowledge\.md|declared-goal\.md))/g)) {
            seen.files[path.basename(match[1])] = fs.readFileSync(match[1], 'utf8');
        }
        const reply = answer(name);
        if (typeof reply !== 'string') return reply;
        const stdout = binary === 'claude' ? JSON.stringify({ result: reply, total_cost_usd: 1.5 }) : binary === 'codex' ? JSON.stringify({ type: 'item.completed', item: { text: reply } }) : JSON.stringify({ result: reply });
        return { exitCode: 0, stdout, stderr: '' };
    };
}

const seenNow = (): Seen => ({ prompts: [], files: {}, ghArgs: [], ran: [] });

/** A PATH of our own, so the test sees only the agent CLIs it creates (the fake exec answers for them by name). */
let bins: string[];
const originalPath = process.env.PATH;
function installFake(dir: string, name: string): string {
    const file = path.join(dir, process.platform === 'win32' ? `${name}.cmd` : name);
    fs.writeFileSync(file, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    return file;
}

/**
 * The repository is built once for the file and copied into each test's own folder: every git command is a
 * process, slow to start on Windows, and the same two commits were made again for every test.
 */
let fixture: string;
/** A copy skips git's transient files (locks, temporary objects), which may vanish while it reads them. */
const notTransient = (source: string) => !/\.lock$|[\\/]tmp_[^\\/]*$/.test(source);
beforeAll(() => {
    repo = fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'reviewer-fixture-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    // No background gc or maintenance after a commit: it writes and deletes files under .git while a test copies it.
    git('config', 'gc.auto', '0');
    git('config', 'maintenance.auto', 'false');
    fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1;\n');
    git('add', '-A');
    git('commit', '-qm', 'init');
    git('checkout', '-qb', 'feature');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src/job.ts'), 'export function job() {\n    return 1;\n}\n');
    git('add', '-A');
    git('commit', '-qm', 'job');
});
afterAll(() => { fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
beforeEach(() => {
    bins = [fs.mkdtempSync(path.join(os.tmpdir(), 'bin-a-')), fs.mkdtempSync(path.join(os.tmpdir(), 'bin-b-'))];
    for (const name of ['claude', 'cursor-agent']) installFake(bins[0], name);
    process.env.PATH = [...bins, originalPath ?? ''].join(path.delimiter);
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'reviewer-'));
    fs.cpSync(fixture, repo, { recursive: true, filter: notTransient });
});
afterEach(() => {
    process.env.PATH = originalPath;
    for (const dir of [repo, ...bins]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('the reviewer', () => {
    it('works from every human review with inline comments and the description, written to files, and blocks on an open point', async () => {
        const seen = seenNow();
        const answer = JSON.stringify({ ...EMPTY, prior_points: [{ point: 'lock before read', severity: 'blocking', resolved: false, evidence: 'src/job.ts:2', file: 'src/job.ts', line: 2, quote: 'export function job() {' }] });
        const result = await runReviewer(repo, 'main', config, fakes(() => answer, seen), () => undefined);
        expect(seen.files['previous-reviews.md']).toContain('Review by senior');
        expect(seen.files['previous-reviews.md']).toContain('- 2026-10-03 src/job.ts:12: Check the lock before the first read.');
        expect(seen.files['previous-reviews.md']).not.toContain('automated');
        expect(seen.files['previous-reviews.md']).not.toContain('self note');
        expect(seen.files['pr-description.md']).toBe('Every read is bounded at both ends.');
        expect(seen.files['full.diff']).toContain('+export function job()');
        expect(seen.ghToken).toBe('token-for-account');
        expect(seen.ghArgs[1].slice(0, 3)).toEqual(['pr', 'view', 'feature']); // by branch: the commit is not on the forge yet
        expect(result).toMatchObject({ outcome: 'findings', reviewers: ['claude'], scope: 'full', cached: false, previousReview: 'senior, 2026-10-03 (1 review)', pr: 42, costUsd: 1.5 });
        expect(result.items).toEqual([expect.objectContaining({ kind: 'prior', issue: 'lock before read', evidence: 'src/job.ts:2', reviewer: 'claude' })]);
        expect(reviewerBlocks(result)).toBe(true);
    });

    it('caches the verdict per commit and inputs, so the same push is free, and the next commit gets a delta review that carries what is not accounted for', async () => {
        const seen = seenNow();
        const open = JSON.stringify({ ...EMPTY, findings: [{ class: 'correctness', file: 'src/job.ts', line: 2, issue: 'returns before the lock', quote: 'export function job() {', consequence: 'a second run reads stale rows', why: 'x' }] });
        const first = await runReviewer(repo, 'main', config, fakes(() => open, seen), () => undefined, { checks: ['src/job.ts:1 Unused export `job`'] });
        expect(first.items).toHaveLength(1);
        const again = await runReviewer(repo, 'main', config, fakes(() => open, seen), () => undefined, { checks: ['src/job.ts:1 Unused export `job`'] });
        expect(again.cached).toBe(true);
        expect(seen.prompts).toHaveLength(1);
        expect(fs.readdirSync(repo).sort()).toEqual(['.git', 'a.ts', 'src']); // nothing written to the working tree

        fs.writeFileSync(path.join(repo, 'src/job.ts'), 'export function job() {\n    return 2;\n}\n');
        git('commit', '-qam', 'tweak');
        // What the checks found changed with the commit: the context changes, the instructions do not, so it is still a delta.
        const delta = await runReviewer(repo, 'main', config, fakes(() => JSON.stringify({ ...EMPTY, prior_points: [], carried: [], resolved_previous: [] }), seen), () => undefined, { checks: ['src/job.ts:2 Unused export `other`'] });
        expect(delta.scope).toBe('delta');
        expect(seen.prompts[1]).toContain('DELTA MODE');
        expect(seen.files['delta.diff']).toContain('-    return 1;');
        expect(JSON.parse(seen.files['previous-open.json'])).toHaveLength(1);
        expect(delta.items).toEqual([expect.objectContaining({ issue: 'returns before the lock', status: 'not accounted for' })]);
        expect(delta.outcome).toBe('findings');
        // The human point the previous verdict resolved (a.ts untouched) was carried, not judged again.
        expect(JSON.parse(seen.files['previous-resolved.json'])).toEqual([expect.objectContaining({ point: 'lock before read', resolved: true })]);
        expect(delta.answerInReply).toEqual([]);
    });

    it('resolves a previous item only with evidence, and never blocks on an item that names code the checkout does not have', async () => {
        const seen = seenNow();
        const first = await runReviewer(repo, 'main', config, fakes(() => JSON.stringify({ ...EMPTY, findings: [{ class: 'correctness', file: 'src/job.ts', line: 2, issue: 'returns before the lock', quote: 'export function job() {', consequence: 'a second run reads stale rows' }, { class: 'dead-code', file: 'src/ghost.ts', line: 1, issue: 'unused', consequence: 'a second run reads stale rows' }, { class: 'dead-code', file: '', issue: 'somewhere, no file named', consequence: 'a second run reads stale rows' }] }), seen), () => undefined);
        expect(first.items.map(i => i.file)).toEqual(['src/job.ts']);
        expect(first.unverified.map(i => i.file)).toEqual(['src/ghost.ts', '']); // a slip and a finding with no place to check: shown, never a block
        const id = first.items[0].id;
        fs.writeFileSync(path.join(repo, 'src/job.ts'), 'export function job() {\n    return 2;\n}\n');
        git('commit', '-qam', 'fix');
        const delta = await runReviewer(repo, 'main', config, fakes(() => JSON.stringify({ ...EMPTY, prior_points: [], resolved_previous: [{ id, evidence: 'src/job.ts:2 the lock comes first now' }] }), seen), () => undefined);
        expect(delta.outcome).toBe('passed');
        expect(delta.resolved).toEqual([{ item: expect.objectContaining({ id }), evidence: 'src/job.ts:2 the lock comes first now' }]);
    });

    it('at push, asks a model only when someone will read the push: an open, non-draft pull request', async () => {
        const seen = seenNow();
        const none = await runReviewer(repo, 'main', config, fakes(() => JSON.stringify(EMPTY), seen, null), () => undefined, { trigger: 'push' });
        expect(none).toMatchObject({ outcome: 'skipped', reason: expect.stringContaining('no pull request for feature') });
        expect(reviewerBlocks(none)).toBe(false);
        expect(seen.prompts).toHaveLength(0);
        const draft = await runReviewer(repo, 'main', config, fakes(() => JSON.stringify(EMPTY), seen, { ...PR, isDraft: true }), () => undefined, { trigger: 'push' });
        expect(draft.reason).toContain('is a draft');
        const asked = await runReviewer(repo, 'main', config, fakes(() => JSON.stringify(EMPTY), seen, null), () => undefined, { trigger: 'review' });
        expect(asked.outcome).toBe('passed'); // on request it reviews without a pull request
        expect(seen.prompts).toHaveLength(1);
    });

    it('for a backtest, reads the named pull request and hides every review and comment from the reviewed moment on', async () => {
        const seen = seenNow();
        const hidden = await runReviewer(repo, 'main', config, fakes(() => JSON.stringify({ ...EMPTY, prior_points: [] }), seen), () => undefined, { pr: 42, reviewsBefore: '2026-10-03', force: true });
        expect(seen.ghArgs.find(a => a[0] === 'pr')?.slice(0, 3)).toEqual(['pr', 'view', '42']);
        expect(seen.files['previous-reviews.md']).toBe('none\n');
        expect(hidden.outcome).toBe('passed');
        const shown = await runReviewer(repo, 'main', config, fakes(() => JSON.stringify({ ...EMPTY, prior_points: [] }), seen), () => undefined, { pr: 42, reviewsBefore: '2026-10-04', force: true });
        expect(seen.files['previous-reviews.md']).toContain('Review by senior');
        expect(shown).toMatchObject({ outcome: 'unavailable', reason: expect.stringContaining('did not report on the human reviews') });
    });

    it('for a backtest, gives the description as it read at the review, never a later edit', async () => {
        const versions = { lastEditedAt: '2026-10-06T00:00:00Z', body: 'today: refunds are issued by the nightly job', userContentEdits: { totalCount: 3, nodes: [
            { editedAt: '2026-10-06T00:00:00Z', diff: 'today: refunds are issued by the nightly job' },
            { editedAt: '2026-10-02T00:00:00Z', diff: 'then: refunds are issued on request' },
            { editedAt: '2026-09-30T00:00:00Z', diff: 'first draft' },
        ] } };
        const withEdits = (answer: () => string, seen: ReturnType<typeof seenNow>, graphql: unknown): Exec => {
            const base = fakes(answer, seen);
            return async (command, args, options) => command === 'gh' && args[0] === 'api' && args[1] === 'graphql'
                ? { exitCode: graphql ? 0 : 1, stdout: JSON.stringify({ data: { repository: { pullRequest: graphql } } }), stderr: '' }
                : base(command, args, options);
        };
        const reply = () => JSON.stringify({ ...EMPTY, prior_points: [] });
        const seen = seenNow();
        await runReviewer(repo, 'main', config, withEdits(reply, seen, versions), () => undefined, { pr: 42, reviewsBefore: '2026-10-03T00:00:00Z', force: true });
        expect(seen.files['pr-description.md']).toBe('then: refunds are issued on request');
        await runReviewer(repo, 'main', config, withEdits(reply, seen, null), () => undefined, { pr: 42, reviewsBefore: '2026-10-03T00:00:00Z', force: true });
        expect(seen.files['pr-description.md']).toContain('could not be recovered');
    });

    it('blind, reviews the commit alone and never asks GitHub', async () => {
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', config, fakes(() => JSON.stringify({ ...EMPTY, prior_points: [] }), seen), () => undefined, { blind: true, trigger: 'backtest', force: true });
        expect(result.outcome).toBe('passed');
        expect(seen.ghArgs).toEqual([]);
        expect(seen.files['previous-reviews.md']).toBe('none\n');
    });

    it('with no GitHub CLI login, is unavailable with the reason; blind, it reviews the change alone and says so in the record', async () => {
        git('checkout', '-q', '--detach'); // a worktree at a commit, as a benchmark or CI runs it
        const seen = seenNow();
        const inner = fakes(() => JSON.stringify({ ...EMPTY, prior_points: [] }), seen);
        const noLogin: Exec = async (command, args, options) => command === 'gh'
            ? (seen.ghArgs.push(args), { exitCode: 1, stdout: '', stderr: 'To get started with GitHub CLI, please run:  gh auth login' })
            : inner(command, args, options);
        const without = await runReviewer(repo, 'main', config, noLogin, () => undefined, { trigger: 'review' });
        expect(without).toMatchObject({ outcome: 'unavailable', reason: expect.stringContaining('could not look up the pull request') });
        expect(without.blind).toBeUndefined();
        seen.ghArgs = [];
        const blind = await runReviewer(repo, 'main', config, noLogin, () => undefined, { trigger: 'review', blind: true });
        expect(blind).toMatchObject({ outcome: 'passed', blind: true });
        expect(seen.ghArgs).toEqual([]);
        expect(blind.record?.blind).toBe(true);
        expect(recordLines(blind.record!).join('\n')).toContain('reviewed without pull request context');
        expect(recordIntact(blind.record!)).toBe(true);
    });

    it('never passes without a verdict: a crash, a malformed answer, an unreadable pull request or no installed reviewer', async () => {
        const crashed = await runReviewer(repo, 'main', config, fakes(() => ({ exitCode: 1, stdout: '', stderr: 'API error' }), seenNow()), () => undefined);
        expect(crashed).toMatchObject({ outcome: 'unavailable', reason: expect.stringContaining('cursor: no answer (exit 1)'), mode: { degraded: expect.stringContaining('claude gave no verdict, cursor judged instead') } }); // asked twice, then the spare judge, which failed too
        const prose = await runReviewer(repo, 'main', config, fakes(() => 'Looks good to me!', seenNow()), () => undefined);
        expect(prose).toMatchObject({ outcome: 'unavailable', reason: expect.stringContaining('no valid verdict') });
        const broken: Exec = async (command, args, options) => command === 'gh' && args[0] === 'pr' ? { exitCode: 1, stdout: '', stderr: 'HTTP 500' } : fakes(() => '', seenNow())(command, args, options);
        expect(await runReviewer(repo, 'main', config, broken, () => undefined)).toMatchObject({ outcome: 'unavailable', reason: expect.stringContaining('could not read the pull request') });
        const seen = { ...seenNow(), installed: [] };
        expect(await runReviewer(repo, 'main', config, fakes(() => '', seen), () => undefined)).toMatchObject({ outcome: 'unavailable', reason: expect.stringContaining('no reviewer installed') });
        for (const result of [crashed, prose]) expect(reviewerBlocks(result as ReviewerResult)).toBe(true);
    });

    it('keeps where each judge run spent its tokens and what it read, labelled, in the local verdict', async () => {
        const seen = seenNow();
        const base = fakes(() => JSON.stringify(EMPTY), seen);
        const streaming: Exec = async (command, args, options) => {
            if (path.basename(command).replace(/\.(cmd|exe)$/, '') !== 'claude' || args[0] === '--version') return base(command, args, options); // claude.cmd on Windows
            const prompt = args[args.indexOf('-p') + 1];
            const diff = /(\S+full\.diff)/.exec(prompt)![1];
            const call = (id: string, name: string, input: object) => ({ type: 'assistant', message: { id: `m-${id}`, usage: { input_tokens: 1, cache_read_input_tokens: 100, cache_creation_input_tokens: 10, output_tokens: 5 }, content: [{ type: 'tool_use', id, name, input }] } });
            const events = [
                call('1', 'Read', { file_path: diff }), call('2', 'Read', { file_path: path.join(repo, 'src/job.ts') }), call('3', 'Read', { file_path: path.join(repo, 'a.ts') }),
                call('4', 'Bash', { command: 'git log -3' }), call('5', 'Grep', { pattern: 'job' }),
                { type: 'result', result: JSON.stringify(EMPTY), total_cost_usd: 0.2, usage: { input_tokens: 5, output_tokens: 25 } },
            ];
            return { exitCode: 0, stdout: events.map(e => JSON.stringify(e)).join('\n'), stderr: '' };
        };
        await runReviewer(repo, 'main', config, streaming, () => undefined, { force: true });
        const store = path.join(repo, '.git', 'rigour-reviewer');
        const verdict = fs.readdirSync(store).filter(f => /^[0-9a-f]{40}\.[0-9a-f]{8}\.json$/.test(f)).map(f => JSON.parse(fs.readFileSync(path.join(store, f), 'utf8')))[0];
        expect(verdict.reviewers[0].trace).toMatchObject({ turns: 5, usage: { input: 5, cacheRead: 500, cacheWrite: 50, output: 25 } });
        expect(verdict.reviewers[0].trace.calls.map((c: any) => c.category)).toEqual(['rigour-input', 'changed-file', 'other-file', 'git', 'search']);
    });

    it('serves the repository\'s own rules to the judge with ids, and blocks on a requirement the judge shows broken', async () => {
        fs.writeFileSync(path.join(repo, 'AGENTS.md'), '# Rules\n\n- `src/job.ts` must take the lock before its first read.\n- Prefer early returns.\n');
        const seen = seenNow();
        const answer = () => {
            const id = /- \[([0-9a-f]{10})\] \(AGENTS\.md, requirement\)/.exec(seen.files['team-knowledge.md'] ?? '')?.[1];
            return JSON.stringify({ ...EMPTY, rules: [{ id, status: 'broken', file: 'src/job.ts', line: 2, quote: 'return 1;', evidence: 'reads before any lock' }] });
        };
        const result = await runReviewer(repo, 'main', config, fakes(answer, seen), () => undefined, { force: true });
        expect(seen.files['team-knowledge.md']).toContain('(AGENTS.md, requirement) `src/job.ts` must take the lock before its first read.');
        expect(result.items.map(i => [i.class, i.file, i.line])).toEqual([['repo-rule', 'src/job.ts', 2]]);
        expect(result.rules).toEqual({ checked: 1, followed: 0, broken: 1, notApplicable: 0 });
    });

    it('asks the judge about the goal the description declares, with the goal check on, and never blocks on it', async () => {
        const body = 'Adds the job.\n\n## Done when\n- `src/job.ts` exists\n- the job takes the lock before it reads\n\n## Invariants\n- a second run never sends twice';
        const goalConfig = ConfigSchema.parse({ version: 1, review: { coverage: false, github_account: 'reviewer-account', goal: 'on', reviewer: { enabled: true, reviewers: ['claude'] } } });
        const seen = seenNow();
        const answer = () => JSON.stringify({ ...EMPTY, goal: [
            { item: 'the job takes the lock before it reads', met: false, file: 'src/job.ts', line: 2, quote: 'return 1;', evidence: 'no lock at all' },
            { item: 'a second run never sends twice', met: false, file: 'src/job.ts', line: 2, quote: 'not in the file', evidence: 'cannot show' },
            { item: 'something met', met: true, file: 'src/job.ts', line: 1 },
        ] });
        const result = await runReviewer(repo, 'main', goalConfig, fakes(answer, seen, { ...PR, body }), () => undefined, { force: true });
        // Only what a model must judge: the item naming a file is the deterministic check's.
        expect(seen.files['declared-goal.md']).toBe('- [done] the job takes the lock before it reads\n- [invariant] a second run never sends twice\n');
        expect(seen.prompts[0]).toContain('The declared goal. The pull request description declares');
        expect(seen.prompts[0]).toContain('"goal":[{"item"');
        expect(result.items).toEqual([]);
        expect(result.advisory.map(i => [i.class, i.issue])).toEqual([['goal', 'the description\'s goal is not met: the job takes the lock before it reads']]);
        expect(result.unverified.map(i => i.class)).toEqual(['goal']); // a quote that is not in the file is never shown as a should-fix

        const off = seenNow();
        await runReviewer(repo, 'main', goalConfig, fakes(() => JSON.stringify(EMPTY), off, { ...PR, body }), () => undefined, { force: true, goal: false });
        expect(off.prompts[0]).not.toContain('The declared goal');
        expect(off.files['declared-goal.md']).toBeUndefined();
    });

    it('writes the record of the review beside the verdict, intact, and returns the same record on a cached read', async () => {
        const seen = seenNow();
        const answer = JSON.stringify({ ...EMPTY, findings: [{ class: 'correctness', file: 'src/job.ts', line: 2, issue: 'returns before the lock', input: 'two runs', consequence: 'two emails', quote: 'return 1;', severity: 'blocking' }] });
        const first = await runReviewer(repo, 'main', config, fakes(() => answer, seen), () => undefined);
        expect(first.record).toMatchObject({ scope: 'full', verified: { blocking: [expect.objectContaining({ issue: 'returns before the lock' })], should_fix: [] }, reported: { human_reviews: 1 }, judges: [expect.objectContaining({ reviewer: 'claude', cost_usd: 1.5 })] });
        expect(first.recordPath).toMatch(/\.record\.json$/);
        const onDisk = JSON.parse(fs.readFileSync(first.recordPath!, 'utf8'));
        expect(recordIntact(onDisk)).toBe(true);
        const again = await runReviewer(repo, 'main', config, fakes(() => { throw new Error('a cached read never runs a judge'); }, seen), () => undefined);
        expect(again.cached).toBe(true);
        expect(again.record?.integrity).toBe(first.record?.integrity);
    });

    it('reviews through the API judge when the team configured one and its key is set, with the same prompt and accounting', async () => {
        const seen = seenNow();
        const calls: any[] = [];
        const fetchImpl = (async (_url: string, init: any) => {
            const body = JSON.parse(init.body);
            calls.push(body);
            const last = body.messages.at(-1);
            const message = last.role === 'user'
                ? { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: /(\S+full\.diff)/.exec(last.content)![1] }) } }] }
                : { role: 'assistant', content: JSON.stringify({ ...EMPTY, findings: [{ class: 'correctness', file: 'src/job.ts', line: 2, issue: 'returns before the lock', input: 'two runs', consequence: 'two emails', quote: 'return 1;', severity: 'blocking' }] }) };
            return new Response(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.05 } }), { status: 200 });
        }) as unknown as typeof fetch;
        const apiConfig = ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['api'], api: { url: 'https://example.test/v1', model: 'qwen3-coder', key_env: 'TEST_JUDGE_KEY' }, reasoning: { api: 'low' } } } });
        const without = await runReviewer(repo, 'main', apiConfig, fakes(() => '', seen), () => undefined, { fetch: fetchImpl });
        expect(without).toMatchObject({ outcome: 'unavailable', reason: expect.stringContaining('no reviewer installed') }); // the key is not set
        process.env.TEST_JUDGE_KEY = 'secret';
        try {
            const result = await runReviewer(repo, 'main', apiConfig, fakes(() => '', seen), () => undefined, { fetch: fetchImpl, force: true });
            expect(result).toMatchObject({ outcome: 'findings', reviewers: ['api'], costUsd: 0.1, items: [expect.objectContaining({ issue: 'returns before the lock', reviewer: 'api' })] });
            expect(calls[0].reasoning_effort).toBe('low');
            expect(calls[0].messages[1].content).toContain('full.diff'); // the same prompt a CLI judge gets
            expect(result.record?.judges).toEqual([{ reviewer: 'api', version: 'qwen3-coder', cost_usd: 0.1, turns: 2 }]);
            expect(calls[0].cache_control).toBeUndefined(); // a model that caches on its own is not asked to
            calls.length = 0;
            const claude = ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['api'], api: { url: 'https://example.test/v1', model: 'anthropic/claude-sonnet-5.5', key_env: 'TEST_JUDGE_KEY' } } } });
            await runReviewer(repo, 'main', claude, fakes(() => '', seen), () => undefined, { fetch: fetchImpl, force: true });
            expect(calls.map(c => c.cache_control)).toEqual([{ type: 'ephemeral' }, { type: 'ephemeral' }]); // Claude caches only when asked
        } finally {
            delete process.env.TEST_JUDGE_KEY;
        }
    });

    it('replaces a judge that gives nothing with the next one installed, and says so', async () => {
        const seen = seenNow();
        const silent = (async () => new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 0 } }), { status: 200 })) as unknown as typeof fetch;
        const twoJudges = ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['api', 'claude'], api: { url: 'https://example.test/v1', model: 'silent-model', key_env: 'TEST_JUDGE_KEY' } } } });
        process.env.TEST_JUDGE_KEY = 'secret';
        try {
            const result = await runReviewer(repo, 'main', twoJudges, fakes(() => JSON.stringify(EMPTY), seen), () => undefined, { fetch: silent, force: true });
            expect(result).toMatchObject({ outcome: 'passed', reviewers: ['claude'], mode: { degraded: expect.stringContaining('api gave no verdict, claude judged instead') } });
            expect(seen.prompts).toHaveLength(1); // claude ran once, after the api judge's two empty answers
        } finally {
            delete process.env.TEST_JUDGE_KEY;
        }
    });

    it('asks a judge once more after an answer that is not a verdict, and is unavailable only when the second is not one either', async () => {
        const seen = seenNow();
        let calls = 0;
        const slipOnce = await runReviewer(repo, 'main', config, fakes(() => (++calls === 1 ? '{"prior_points":[], "findings":[{"class"' : JSON.stringify(EMPTY)), seen), () => undefined, { force: true });
        expect(slipOnce.outcome).toBe('passed');
        expect(seen.prompts).toHaveLength(2);
        let crashes = 0;
        const crashOnce = seenNow();
        const recovered = await runReviewer(repo, 'main', config, fakes(() => (++crashes === 1 ? { exitCode: 1, stdout: '', stderr: 'API error' } : JSON.stringify(EMPTY)), crashOnce), () => undefined, { force: true });
        expect(recovered.outcome).toBe('passed'); // a run that died is asked once more too
        const twice = seenNow();
        // Each fake run reports $1.50: a review cap that leaves room for all three, so only the slips decide here.
        const roomy = ConfigSchema.parse({ ...config, review: { ...config.review, reviewer: { ...config.review.reviewer, max_usd_per_review: 10 } } });
        const slipTwice = await runReviewer(repo, 'main', roomy, fakes(() => 'not json', twice), () => undefined, { force: true });
        expect(slipTwice).toMatchObject({ outcome: 'unavailable', reason: expect.stringContaining('no valid verdict') });
        expect(twice.prompts).toHaveLength(3); // once more, then the spare judge once: never a loop
    });

    it("stops a review at its cost cap, and says the cap is why no other judge was asked", async () => {
        const seen = seenNow();
        // $1.50 a run against $2 a review: the retry fits ($1.50 spent), the spare judge does not ($3.00).
        const capped = ConfigSchema.parse({ ...config, review: { ...config.review, reviewer: { ...config.review.reviewer, max_usd_per_review: 2 } } });
        const result = await runReviewer(repo, 'main', capped, fakes(() => 'not json', seen), () => undefined, { force: true });
        expect(seen.prompts).toHaveLength(2);
        expect(result).toMatchObject({ outcome: 'unavailable', reason: expect.stringContaining("no other judge asked: this review's cost cap is reached: $3.00 of $2.00 spent by this review (review.reviewer.max_usd_per_review)") });
    });

    it("gives each claude run what is left of the review's cost cap, so it stops itself there instead of overspending", async () => {
        const seen = seenNow();
        const capped = ConfigSchema.parse({ ...config, review: { ...config.review, reviewer: { ...config.review.reviewer, max_usd_per_review: 2 } } });
        const current: Exec = async (command, args, options) => path.basename(command).replace(/\.(cmd|exe)$/, '') === 'claude' && args[0] === '--version'
            ? { exitCode: 0, stdout: '2.1.332 (Claude Code)\n', stderr: '' }
            : fakes(() => 'not json', seen)(command, args, options);
        await runReviewer(repo, 'main', capped, current, () => undefined, { force: true });
        const budgets = (seen.args ?? []).filter(a => a.includes('-p')).map(a => a[a.indexOf('--max-budget-usd') + 1]);
        expect(budgets).toEqual(['2', '0.5']); // $1.50 spent by the first run: the retry may spend the rest, and no more
    });

    it("counts a codex run's tokens at its model's list price against the caps, and says when a judge's cost cannot be counted", async () => {
        installFake(bins[0], 'codex');
        const codexOnly = (reviewer: Record<string, unknown>) => ConfigSchema.parse({ ...config, review: { ...config.review, reviewer: { ...config.review.reviewer, reviewers: ['codex'], ...reviewer } } });
        // A million fresh input tokens and 100k output on gpt-5.4: $2.50 + $1.50. Codex reports tokens, never dollars.
        const withTokens = (seen: Seen): Exec => async (command, args, options) => {
            const out = await fakes(() => 'not json', seen)(command, args, options);
            if (path.basename(command).replace(/\.(cmd|exe)$/, '') !== 'codex' || args[0] === '--version') return out;
            return { ...out, stdout: `${out.stdout}\n${JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1_000_000, cached_input_tokens: 0, output_tokens: 100_000, reasoning_output_tokens: 0 } })}` };
        };
        const seen = { ...seenNow(), installed: ['codex'] };
        const priced = await runReviewer(repo, 'main', codexOnly({ models: { codex: 'gpt-5.4' }, max_usd_per_review: 3 }), withTokens(seen), () => undefined, { force: true });
        expect(seen.prompts).toHaveLength(1); // $4.00 spent: no retry inside a $3 cap
        expect(priced.reason).toContain("this review's cost cap is reached: $4.00 of $3.00");
        const cursorSeen = { ...seenNow(), installed: ['cursor-agent'] };
        const cursorOnly = ConfigSchema.parse({ ...config, review: { ...config.review, reviewer: { ...config.review.reviewer, reviewers: ['cursor'] } } });
        const cursor = await runReviewer(repo, 'main', cursorOnly, fakes(() => JSON.stringify(EMPTY), cursorSeen), () => undefined, { force: true });
        expect(cursor.mode?.caveats).toContain('cost not counted toward max_usd_per_review or max_usd_per_day: cursor reports no usage');
        // A review that gives no verdict says it too: its runs were not counted either.
        const failed = await runReviewer(repo, 'main', cursorOnly, fakes(() => 'not json', { ...seenNow(), installed: ['cursor-agent'] }), () => undefined, { force: true });
        expect(failed.outcome).toBe('unavailable');
        expect(failed.mode?.caveats).toContain('cost not counted toward max_usd_per_review or max_usd_per_day: cursor reports no usage');
    });

    /** A fake Claude Code that holds --max-budget-usd as the real one does: at its own price ($1.50 a run here), never Rigour's. */
    const enforcing = (seen: Seen, reply: string): Exec => async (command, args, options) => {
        const claude = path.basename(command).replace(/\.(cmd|exe)$/, '') === 'claude';
        if (claude && args[0] === '--version') return { exitCode: 0, stdout: '2.1.332 (Claude Code)\n', stderr: '' };
        const out = await fakes(() => reply, seen)(command, args, options);
        if (!claude || args[0] === '--version') return out;
        const budget = args.includes('--max-budget-usd') ? Number(args[args.indexOf('--max-budget-usd') + 1]) : Infinity;
        return budget < 1.5 ? { exitCode: 1, stdout: JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', result: '', total_cost_usd: 1.5 }), stderr: '' } : out;
    };

    it('stops at the cap once, says the cap is why, and asks no retry and no other judge', async () => {
        // $1.50 a run against a $1 cap: the run is stopped by its budget. It is not a slip to retry, nor a reason to ask cursor.
        const seen = seenNow();
        const capped = ConfigSchema.parse({ ...config, review: { ...config.review, reviewer: { ...config.review.reviewer, max_usd_per_review: 1 } } });
        const result = await runReviewer(repo, 'main', capped, enforcing(seen, JSON.stringify(EMPTY)), () => undefined, { force: true });
        expect(seen.prompts).toHaveLength(1);
        expect(result.outcome).toBe('unavailable');
        expect(result.reason).toContain("claude stopped at this review's cost cap: $1.50 spent of $1.00 (review.reviewer.max_usd_per_review)");
        // The cap's words once: the spare judge's refusal does not repeat them.
        expect(result.reason!.split("stopped at this review's cost cap").length - 1).toBe(1);
    });

    for (const cursorMs of [0, 300]) {
        it(`never asks a judge again that stopped at its share of the cap, and says its share was the reason, not the review's cap (other judge done after ${cursorMs} ms)`, async () => {
            // Two judges share a $2 cap ($1 each). Claude's run costs $1.50, over its share but not the cap: it gives no
            // verdict and is not asked again (a retry from what is left was given out twice beside another judge's retry).
            const seen = seenNow();
            const budgets: number[] = [];
            const panel = ConfigSchema.parse({ ...config, review: { ...config.review, reviewer: { ...config.review.reviewer, mode: 'full', judges: 2, max_usd_per_review: 2 } } });
            const exec: Exec = async (command, args, options) => {
                const claude = path.basename(command).replace(/\.(cmd|exe)$/, '') === 'claude';
                if (claude && args[0] === '--version') return { exitCode: 0, stdout: '2.1.332 (Claude Code)\n', stderr: '' };
                const cursor = /^cursor/.test(path.basename(command));
                if (cursor && args[0] !== '--version') await new Promise(resolve => setTimeout(resolve, cursorMs));
                const out = await fakes(() => JSON.stringify(EMPTY), seen)(command, args, options);
                if (!claude || args[0] === '--version') return out;
                budgets.push(Number(args[args.indexOf('--max-budget-usd') + 1]));
                if (budgets.length === 1) return { exitCode: 1, stdout: JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', result: '', total_cost_usd: 1.5 }), stderr: '' };
                return { ...out, stdout: JSON.stringify({ type: 'result', result: JSON.stringify(EMPTY), total_cost_usd: 0.3 }) };
            };
            const result = await runReviewer(repo, 'main', panel, exec, () => undefined, { force: true });
            expect(budgets).toEqual([1]); // its share, once
            expect(JSON.stringify(result)).toContain('claude: no verdict: stopped at its share of the cost cap ($1.50 spent of its $1.00 share)');
            expect(JSON.stringify(result)).not.toContain("stopped at this review's cost cap");
            // The panel asks for two judges and one answered, with no other judge installed: unavailable, as for any judge that gives none.
            expect(result.outcome).toBe('unavailable');
            expect([...result.reviewers].sort()).toEqual(['claude', 'cursor']);
        });
    }

    it('names the share as the reason when one of three judges stops at it, and keeps the panel unavailable rather than a quieter one', async () => {
        const seen = seenNow();
        const budgets: number[] = [];
        const panel = ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude', 'cursor', 'api'], mode: 'full', judges: 3, max_usd_per_review: 3, api: { url: 'https://example.test/v1', model: 'some-model', key_env: 'TEST_JUDGE_KEY' } } } });
        const fetchImpl = (async () => new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(EMPTY) } }], usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.1 } }), { status: 200 })) as unknown as typeof fetch;
        const exec: Exec = async (command, args, options) => {
            const claude = path.basename(command).replace(/\.(cmd|exe)$/, '') === 'claude';
            if (claude && args[0] === '--version') return { exitCode: 0, stdout: '2.1.332 (Claude Code)\n', stderr: '' };
            const out = await fakes(() => JSON.stringify(EMPTY), seen)(command, args, options);
            if (!claude || args[0] === '--version') return out;
            budgets.push(Number(args[args.indexOf('--max-budget-usd') + 1]));
            return { exitCode: 1, stdout: JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', result: '', total_cost_usd: 1.2 }), stderr: '' };
        };
        process.env.TEST_JUDGE_KEY = 'secret';
        try {
            const result = await runReviewer(repo, 'main', panel, exec, () => undefined, { fetch: fetchImpl, force: true });
            expect([...result.reviewers].sort()).toEqual(['api', 'claude', 'cursor']);
            expect(budgets).toEqual([1]);
            expect(result.outcome).toBe('unavailable');
            expect(result.reason).toContain('claude: no verdict: stopped at its share of the cost cap ($1.20 spent of its $1.00 share)');
            expect(result.reason).not.toContain("this review's cost cap");
        } finally {
            delete process.env.TEST_JUDGE_KEY;
        }
    });

    it('keeps a review that a judge, a retry and a share stop run under two judges within the cap plus one turn', async () => {
        // Round 4: with claude and the API judge under $2, claude stopped at its share and the API judge's malformed answer
        // was retried, both from the same leftover: $2.80 was spent, every run inside the budget it was given.
        const seen = seenNow();
        let apiCalls = 0;
        const fetchImpl = (async () => {
            apiCalls++;
            const content = apiCalls === 1 ? 'not a verdict' : JSON.stringify(EMPTY);
            return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.4 } }), { status: 200 });
        }) as unknown as typeof fetch;
        const pair = ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude', 'api'], mode: 'full', judges: 2, max_usd_per_review: 2, api: { url: 'https://example.test/v1', model: 'some-model', key_env: 'TEST_JUDGE_KEY' } } } });
        const exec: Exec = async (command, args, options) => {
            const claude = path.basename(command).replace(/\.(cmd|exe)$/, '') === 'claude';
            if (claude && args[0] === '--version') return { exitCode: 0, stdout: '2.1.332 (Claude Code)\n', stderr: '' };
            const out = await fakes(() => JSON.stringify(EMPTY), seen)(command, args, options);
            if (!claude || args[0] === '--version') return out;
            return { exitCode: 1, stdout: JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', result: '', total_cost_usd: 1.4 }), stderr: '' };
        };
        process.env.TEST_JUDGE_KEY = 'secret';
        try {
            const result = await runReviewer(repo, 'main', pair, exec, () => undefined, { fetch: fetchImpl, force: true });
            expect(apiCalls).toBe(2); // the malformed answer, asked once more
            expect(result.spentUsd ?? result.costUsd).toBeLessThanOrEqual(2 + 0.4); // the cap, plus at most one turn
            expect(JSON.stringify(result)).toContain('claude: no verdict: stopped at its share of the cost cap');
        } finally {
            delete process.env.TEST_JUDGE_KEY;
        }
    });

    for (const daily of [{ max_runs_per_day: 2 }, { max_usd_per_day: 1 }]) {
        it(`starts no run past the daily cap (${Object.keys(daily)[0]}): a judge stopped at its share is not asked again, and a malformed answer only inside the cap`, async () => {
            // Round 4: share retries skipped the daily caps; three runs under max_runs_per_day: 2, $2 under max_usd_per_day: 1.
            const seen = seenNow();
            let runs = 0;
            let spentToday = 0;
            const panel = ConfigSchema.parse({ ...config, review: { ...config.review, reviewer: { ...config.review.reviewer, mode: 'full', judges: 2, max_usd_per_review: 2, ...daily } } });
            const exec: Exec = async (command, args, options) => {
                const claude = path.basename(command).replace(/\.(cmd|exe)$/, '') === 'claude';
                if (claude && args[0] === '--version') return { exitCode: 0, stdout: '2.1.332 (Claude Code)\n', stderr: '' };
                const judge = /^(claude|cursor)/.test(path.basename(command)) && args[0] !== '--version';
                if (judge) runs++;
                const out = await fakes(() => JSON.stringify(EMPTY), seen)(command, args, options);
                if (!claude || args[0] === '--version') return out;
                spentToday += 1;
                return { exitCode: 1, stdout: JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', result: '', total_cost_usd: 1 }), stderr: '' };
            };
            const result = await runReviewer(repo, 'main', panel, exec, () => undefined, { force: true });
            expect(runs).toBe(2); // one run each: claude, stopped at its share, is not asked again
            expect(spentToday).toBe(1);
            expect(result.outcome).toBe('unavailable');
            expect(result.reason).toMatch(daily.max_usd_per_day ? /claude stopped at today's cost cap: \$1\.00 spent today of \$1\.00/ : /claude: no verdict: stopped at its share of the cost cap \(\$1\.00 spent of its \$1\.00 share\)/);
        });
    }

    it("ends at the review's cap, saying what was spent, when a judge stopped at its share leaves less than a cent", async () => {
        const seen = seenNow();
        const budgets: number[] = [];
        const panel = ConfigSchema.parse({ ...config, review: { ...config.review, reviewer: { ...config.review.reviewer, mode: 'full', judges: 2, max_usd_per_review: 2 } } });
        const exec: Exec = async (command, args, options) => {
            const claude = path.basename(command).replace(/\.(cmd|exe)$/, '') === 'claude';
            if (claude && args[0] === '--version') return { exitCode: 0, stdout: '2.1.332 (Claude Code)\n', stderr: '' };
            const out = await fakes(() => JSON.stringify(EMPTY), seen)(command, args, options);
            if (!claude || args[0] === '--version') return out;
            budgets.push(Number(args[args.indexOf('--max-budget-usd') + 1]));
            return { exitCode: 1, stdout: JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', result: '', total_cost_usd: 1.995 }), stderr: '' };
        };
        const result = await runReviewer(repo, 'main', panel, exec, () => undefined, { force: true });
        expect(result.outcome).toBe('unavailable');
        expect(budgets).toEqual([1]); // never started again on less than a cent
        expect(result.reason).toContain("claude stopped at this review's cost cap: $2.00 spent of $2.00");
    });

    it("never gives a gateway model's run a budget Claude Code would hold at another model's price", async () => {
        // Claude Code prices `anthropic/claude-haiku-5.5` at its default model's rates: with the flag, the run would stop after cents.
        const seen = seenNow();
        const gateway = ConfigSchema.parse({ ...config, review: { ...config.review, reviewer: { ...config.review.reviewer, max_usd_per_review: 1, models: { claude: 'anthropic/claude-haiku-5.5' } } } });
        const result = await runReviewer(repo, 'main', gateway, enforcing(seen, JSON.stringify(EMPTY)), () => undefined, { force: true });
        expect(seen.args?.find(a => a.includes('-p'))).not.toContain('--max-budget-usd');
        expect(result.outcome).toBe('passed');
    });

    it("counts a gateway model's runs at Rigour's price for their tokens, not the figure Claude Code guessed for an id it did not know", async () => {
        const seen = seenNow();
        const capped = ConfigSchema.parse({ ...config, review: { ...config.review, reviewer: { ...config.review.reviewer, max_usd_per_review: 2 } } });
        // Each run reports $1.50 again, but names its model, as Claude Code does through OpenRouter: about a cent at Haiku 5.5's rates.
        const viaGateway: Exec = async (command, args, options) => {
            const out = await fakes(() => 'not json', seen)(command, args, options);
            if (path.basename(command).replace(/\.(cmd|exe)$/, '') !== 'claude' || args[0] === '--version') return out;
            const usage = { input_tokens: 2_000, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 20_000, output_tokens: 3_000 };
            const events = [{ type: 'system', subtype: 'init', model: 'anthropic/claude-haiku-5.5' }, { type: 'result', result: 'not json', total_cost_usd: 1.5, usage }];
            return { ...out, stdout: events.map(e => JSON.stringify(e)).join('\n') };
        };
        const result = await runReviewer(repo, 'main', capped, viaGateway, () => undefined, { force: true });
        expect(seen.prompts).toHaveLength(3); // the retry and the spare judge both fit under the cap now
        expect(result).toMatchObject({ outcome: 'unavailable', reason: expect.stringContaining('no valid verdict') });
        expect(result.reason).not.toContain('cost cap');
    });

    it('says what was asked and that nothing ran when a review ends early, with why a judge is missing', async () => {
        const seen = { ...seenNow(), installed: ['claude'] }; // cursor is listed but not installed
        const unreadable: Exec = async (command, args, options) => command === 'gh' && args[0] === 'pr' ? { exitCode: 1, stdout: '', stderr: 'gh auth login required' } : fakes(() => '', seen)(command, args, options);
        const result = await runReviewer(repo, 'main', config, unreadable, () => undefined, { choice: { mode: 'full', panel: true } });
        expect(result).toMatchObject({ outcome: 'unavailable', reviewers: ['claude'] });
        expect(result.mode).toMatchObject({ asked: 'panel', ran: 'none', source: 'flag', degraded: expect.stringContaining('not installed: cursor-agent') });

        const early = await runReviewer(repo, 'main', config, fakes(() => '', { ...seenNow(), installed: [] }), () => undefined, { choice: { mode: 'full', panel: true } });
        expect(early).toMatchObject({ outcome: 'unavailable', mode: { asked: 'panel', ran: 'none', source: 'flag' } }); // before any judge was found
    });

    it('never answers --full with the cached delta verdict for the same commit; a cached full verdict still answers it', async () => {
        const fullTeam = ConfigSchema.parse({ version: 1, review: { coverage: false, github_account: 'reviewer-account', reviewer: { enabled: true, reviewers: ['claude', 'cursor'], mode: 'full' } } });
        const seen = seenNow();
        const whole = () => JSON.stringify(EMPTY);
        const quiet = () => JSON.stringify({ ...EMPTY, prior_points: [], carried: [], resolved_previous: [] });
        expect((await runReviewer(repo, 'main', fullTeam, fakes(whole, seen), () => undefined)).scope).toBe('full');
        fs.writeFileSync(path.join(repo, 'src/job.ts'), 'export function job() {\n    return 2;\n}\n');
        git('commit', '-qam', 'tweak');
        const delta = await runReviewer(repo, 'main', fullTeam, fakes(quiet, seen), () => undefined);
        expect(delta).toMatchObject({ scope: 'delta', cached: false });

        const full = await runReviewer(repo, 'main', fullTeam, fakes(whole, seen), () => undefined, { full: true });
        expect(full).toMatchObject({ scope: 'full', cached: false, why: 'full review requested' });
        const prompts = seen.prompts.length;
        const again = await runReviewer(repo, 'main', fullTeam, fakes(() => { throw new Error('a cached full verdict runs no judge'); }, seen), () => undefined, { full: true });
        expect(again).toMatchObject({ scope: 'full', cached: true });
        expect(seen.prompts).toHaveLength(prompts);
    });

    it('in full mode runs two vendors and resolves a human point only when both say so', async () => {
        const seen = seenNow();
        const by = (name: string) => JSON.stringify({ ...EMPTY, prior_points: [{ point: 'lock before read', severity: 'blocking', resolved: name === 'claude', evidence: 'src/job.ts:2', file: 'src/job.ts', line: 2, quote: 'export function job() {' }], findings: name === 'cursor' ? [{ class: 'dead-code', file: 'a.ts', line: 1, issue: 'a is unused', consequence: 'a second run reads stale rows', quote: 'export const a = 1;' }] : [] });
        const result = await runReviewer(repo, 'main', config, fakes(by, seen), () => undefined, { full: true });
        expect(result.reviewers).toEqual(['claude', 'cursor']);
        expect(result.items.map(i => [i.kind, i.reviewer])).toEqual([['prior', 'cursor']]);
        expect(result.notes.map(i => [i.kind, i.file, i.reviewer])).toEqual([['finding', 'a.ts', 'cursor']]); // a.ts is not in the change: what the code already had
        expect(seen.prompts).toHaveLength(2);
    });
});

describe('the orchestrator', () => {
    const finding = { class: 'correctness', file: 'src/job.ts', line: 2, issue: 'returns before the lock', input: 'two runs', consequence: 'two emails', quote: 'return 1;', severity: 'blocking' };
    /** Which pass a prompt is: its part file for an orchestrated pass, 'single' for one judge's whole review. */
    const passOf = (prompt: string) => /Your part of the diff is in\n(\S+)/.exec(prompt)?.[1]?.split(/[\\/]/).pop() ?? 'single';
    /** Answers by pass: a reply, 'fail' for a run that gives no answer, or 'fail-paid' for one that reports $0.70 and no answer. */
    const judge = (seen: Seen, replies: Record<string, string>) => () => {
        const reply = replies[passOf(seen.prompts.at(-1)!)] ?? JSON.stringify(EMPTY);
        if (reply === 'fail') return { exitCode: 1, stdout: '', stderr: 'crashed' };
        if (reply === 'fail-paid') return { exitCode: 1, stdout: JSON.stringify({ result: '', total_cost_usd: 0.7 }), stderr: 'crashed' };
        return reply;
    };
    /** A one-minute timeout holds a claude pass to 30,000 characters (passLimit), so a modest change is over it. */
    const TIMEOUT = 60_000;
    const orch = (extra: Record<string, unknown> = {}) => ConfigSchema.parse({ version: 1, review: { coverage: false, github_account: 'reviewer-account', reviewer: { enabled: true, reviewers: ['claude', 'cursor'], timeout_ms: TIMEOUT, ...extra } } });
    const store = async () => (await VerdictStore.open(repo, fakes(() => '', seenNow())))!;
    /** About 2,800 characters of reads in each of `files` new files, each name its own: 24 is over the limit and splits in three parts of whole files. */
    function bigChange(files = 24) {
        for (let f = 0; f < files; f++) {
            fs.writeFileSync(path.join(repo, `src/load${f}.ts`), `${Array.from({ length: 30 }, (_, i) => `export async function load${f}x${i}(db) { return db.query('select * from orders${f} where id = ${i}'); }`).join('\n')}\n`);
        }
        git('add', '-A');
        git('commit', '-qm', 'big');
    }
    /** What the plan said a split needs, from a review's record. */
    const needsOf = (result: ReviewerResult) => Number(/split needs (\d+) chars/.exec(result.mode?.specialists?.plan ?? '')?.[1]);
    /** Credit the ledger by `chars`: one orchestrated review that gave its runs that much less than one judge would have had. */
    const credit = async (chars: number) => (await store()).recordCost({ at: new Date().toISOString(), mode: 'orchestrator', lines: 1, projectedSingleChars: chars, actualChars: 0, actualUsd: 0, runs: 0 });

    it('reviews a small change in one combined pass, with only the parts triage picked and its slice of the diff', async () => {
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', config, fakes(judge(seen, {}), seen), () => undefined, { orchestrator: true, force: true });
        expect(seen.prompts.map(passOf)).toEqual(['part-1.diff']);
        expect(seen.prompts[0]).toContain('you do these: earlier human review points; correctness: merge impact');
        expect(seen.prompts[0]).not.toContain('production cost: every read');
        // Each part's own steps, as this prompt numbers them: src/job.ts touches no data, so there is no journey to ask for.
        expect(seen.prompts[0]).toContain('Do step(s) 1 (Prior points), 2 (Review the diff), 3 (Redundancy), 5 (Merge impact), 6 (Sibling parity) above, fully.');
        expect(result.mode).toMatchObject({ asked: 'orchestrator', ran: 'orchestrator', specialists: { selected: ['prior-points', 'correctness', 'cleanup'], missing: [], passes: [{ specialists: ['prior-points', 'correctness', 'cleanup'] }] } });
        expect((await store()).costs().at(-1)).toMatchObject({ mode: 'orchestrator', runs: 1, actualUsd: 1.5 });
    });

    it('runs no model on a change with nothing for it to review: no run, no spend, and the review credits the ledger', async () => {
        git('checkout', '-q', 'main');
        git('checkout', '-qb', 'locks');
        fs.writeFileSync(path.join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
        git('add', '-A');
        git('commit', '-qm', 'locks');
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', config, fakes(judge(seen, {}), seen, null), () => undefined, { orchestrator: true, force: true });
        expect(seen.prompts).toEqual([]);
        expect(result).toMatchObject({ outcome: 'passed', mode: { ran: 'orchestrator', specialists: { selected: [], passes: [], none: 'nothing for the model reviewer to review' } } });
        expect(result.record).toBeDefined();
        const kept = await store();
        expect(kept.spend().runs).toBe(0);
        expect(kept.costs().at(-1)).toMatchObject({ mode: 'orchestrator', runs: 0, actualChars: 0, actualUsd: 0, projectedChars: 0 });
        expect(kept.costs().at(-1)!.projectedSingleChars).toBeGreaterThan(0);
    });

    it('keeps a change over the judge\'s limit one pass with an empty ledger, and says what a split would need', async () => {
        bigChange();
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', orch(), fakes(judge(seen, {}), seen), () => undefined, { orchestrator: true, force: true });
        expect(seen.prompts.map(passOf)).toEqual(['part-1.diff']);
        expect(result.mode?.specialists?.plan).toMatch(/^over the judge's limit; ledger 0 chars, split needs \d+ chars: one pass$/);
        expect(result.mode?.specialists?.limit).toEqual({ judge: 'claude', chars: passLimit('claude', TIMEOUT) });
    });

    it('runs one pass, whatever the ledger holds, for a change that would need more than three parts', async () => {
        bigChange(40);
        await credit(10_000_000);
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', orch(), fakes(judge(seen, {}), seen), () => undefined, { orchestrator: true, force: true });
        expect(seen.prompts.map(passOf)).toEqual(['part-1.diff']);
        const needs = Number(/^over the judge's limit; needs (\d+) parts > 3: one pass$/.exec(result.mode?.specialists?.plan ?? '')?.[1]);
        expect(needs).toBeGreaterThan(3);
    });

    for (const othersMs of [0, 300]) {
        it(`never asks a pass again that stopped at its share: it is a part not reviewed, and the others' verdicts stand (others done after ${othersMs} ms)`, async () => {
            bigChange();
            await credit(10_000_000);
            const seen = seenNow();
            const budgets: Record<string, number[]> = {};
            const base = fakes(judge(seen, {}), seen);
            const exec: Exec = async (command, args, options) => {
                const claude = path.basename(command).replace(/\.(cmd|exe)$/, '') === 'claude';
                if (claude && args[0] === '--version') return { exitCode: 0, stdout: '2.1.332 (Claude Code)\n', stderr: '' };
                const out = await base(command, args, options);
                if (!claude) return out;
                const pass = passOf(args.find(a => a.includes('Your part of the diff is in')) ?? '');
                const budget = Number(args[args.indexOf('--max-budget-usd') + 1]);
                (budgets[pass] ??= []).push(budget);
                if (pass === 'part-1.diff' && budgets[pass].length === 1) return { exitCode: 1, stdout: JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', result: '', total_cost_usd: budget + 0.2 }), stderr: '' };
                if (pass !== 'part-1.diff') await new Promise(resolve => setTimeout(resolve, othersMs));
                return { exitCode: 0, stdout: JSON.stringify({ type: 'result', result: JSON.stringify(EMPTY), total_cost_usd: 0.1 }), stderr: '' };
            };
            const result = await runReviewer(repo, 'main', orch({ max_usd_per_review: 3 }), exec, () => undefined, { orchestrator: true, force: true });
            const passes = Object.keys(budgets).length;
            expect(passes).toBeGreaterThan(1);
            expect(budgets['part-1.diff']).toHaveLength(1); // its share, once
            // More than half of the parts came back: the review stands on them, and says which part was not reviewed.
            expect(result.outcome).toBe('passed');
            expect(result.mode?.specialists?.missing).toHaveLength(1);
            expect(result.mode?.degraded).toContain('not reviewed');
        }, 60_000);
    }

    it('records whether each pass read beyond its slice: true outside it, false inside it, null without a trace', async () => {
        fs.writeFileSync(path.join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n'); // changed, and in no slice: no model reviews a lockfile
        git('add', '-A');
        git('commit', '-qm', 'lock');
        const tracing = (file: string | undefined): Exec => {
            const base = fakes(() => JSON.stringify(EMPTY), seenNow());
            return async (command, args, options) => {
                if (path.basename(command).replace(/\.(cmd|exe)$/, '') !== 'claude' || args[0] === '--version' || file === undefined) return base(command, args, options);
                const read = { type: 'assistant', message: { id: 'm-1', usage: {}, content: [{ type: 'tool_use', id: '1', name: 'Read', input: { file_path: path.join(repo, file) } }] } };
                return { exitCode: 0, stdout: [read, { type: 'result', result: JSON.stringify(EMPTY), total_cost_usd: 0.1 }].map(e => JSON.stringify(e)).join('\n'), stderr: '' };
            };
        };
        const beyond = async (file: string | undefined) => (await runReviewer(repo, 'main', config, tracing(file), () => undefined, { orchestrator: true, force: true })).mode?.specialists?.passes[0].readBeyondSlice;
        expect(await beyond('pnpm-lock.yaml')).toBe(true);
        expect(await beyond('src/job.ts')).toBe(false);
        expect(await beyond(undefined)).toBeNull();
    });

    it('splits by hunk only when the ledger covers it: one unit short is one pass; covered, every part within the limit, and a point two parts raise is one item', async () => {
        bigChange();
        const first = await runReviewer(repo, 'main', orch(), fakes(judge(seenNow(), {}), seenNow()), () => undefined, { orchestrator: true, force: true });
        const needs = needsOf(first);
        const held = ledger((await store()).costs(), undefined).credit;
        await credit(needs - 1 - held);
        const short = seenNow();
        const one = await runReviewer(repo, 'main', orch(), fakes(judge(short, {}), short), () => undefined, { orchestrator: true, force: true });
        expect(short.prompts).toHaveLength(1);
        expect(one.mode?.specialists?.plan).toContain(`ledger ${needs - 1} chars, split needs ${needs} chars: one pass`);
        await credit(1 - ledger((await store()).costs(), undefined).credit + (needs - 1));
        const seen = seenNow();
        const both = JSON.stringify({ ...EMPTY, findings: [finding] });
        const result = await runReviewer(repo, 'main', orch(), fakes(judge(seen, { 'part-1.diff': both, 'part-2.diff': both }), seen), () => undefined, { orchestrator: true, force: true });
        const passes = result.mode!.specialists!.passes;
        expect(passes.length).toBeGreaterThan(1);
        for (const pass of passes) expect(pass.chars).toBeLessThanOrEqual(passLimit('claude', TIMEOUT));
        expect(seen.prompts.map(passOf).sort()).toEqual(passes.map((_, i) => `part-${i + 1}.diff`).sort());
        expect(result.items).toHaveLength(1); // the same point from two parts is one item
    });

    it('runs one combined pass, not one judge, when the caps leave one run but not every part', async () => {
        bigChange();
        await credit(10_000_000);
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', orch({ max_runs_per_day: 2 }), fakes(judge(seen, {}), seen), () => undefined, { orchestrator: true, force: true });
        expect(seen.prompts.map(passOf)).toEqual(['part-1.diff']);
        expect(result.mode).toMatchObject({ ran: 'orchestrator', specialists: { plan: expect.stringMatching(/^the caps leave one run, not \d+: one pass$/) } });
    });

    it('falls back to one judge when the pass gives no verdict, and records one cost row with both runs, the failed one\'s dollars included', async () => {
        const seen = seenNow();
        const before = (await store()).costs().length;
        const result = await runReviewer(repo, 'main', config, fakes(judge(seen, { 'part-1.diff': 'fail-paid' }), seen), () => undefined, { orchestrator: true, force: true });
        expect(seen.prompts.map(passOf)).toEqual(['part-1.diff', 'single']);
        expect(result.mode).toMatchObject({ asked: 'orchestrator', ran: 'single', specialists: { fallback: '0 of 1 passes returned' } });
        expect(result.outcome).toBe('passed');
        const rows = (await store()).costs();
        expect(rows).toHaveLength(before + 1);
        expect(rows.at(-1)).toMatchObject({ mode: 'orchestrator', runs: 2, actualUsd: 2.2 });
        expect(result.spentUsd).toBe(2.2); // what --json reports as spent_usd: the failed pass and the fallback
        expect(rows.at(-1)!.actualChars).toBeGreaterThan(rows.at(-1)!.projectedSingleChars); // the failed pass lowers the ledger
    });

    it('runs the fallback once: no retry and no spare judge', async () => {
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', config, fakes(judge(seen, { 'part-1.diff': 'fail', single: 'fail' }), seen), () => undefined, { orchestrator: true, force: true });
        expect(seen.prompts.map(passOf)).toEqual(['part-1.diff', 'single']);
        expect(result.outcome).toBe('unavailable');
        expect((await store()).costs().at(-1)).toMatchObject({ mode: 'orchestrator', runs: 2 });
    });

    it('is unavailable when the pass gives no verdict and the caps leave no run for one judge', async () => {
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', orch({ max_runs_per_day: 1 }), fakes(judge(seen, { 'part-1.diff': 'fail' }), seen), () => undefined, { orchestrator: true, force: true });
        expect(seen.prompts).toHaveLength(1);
        expect(result.outcome).toBe('unavailable');
        expect(result.reason).toContain('0 of 1 passes returned, and the caps leave no run for one judge');
    });

    it('freezes the baseline once: later reviews of any kind never move it', async () => {
        const kept = await store();
        for (let i = 0; i < 20; i++) kept.recordCost({ at: '', mode: 'single', lines: 10, projectedSingleChars: 1000, actualChars: 1000, actualUsd: 1, runs: 1 });
        const frozen = kept.freezeBaseline(BASELINE_MIN_SINGLES);
        expect(frozen).toMatchObject({ usdPerChar: 0.001, singles: 20 });
        for (let i = 0; i < 250; i++) kept.recordCost({ at: '', mode: 'orchestrator', lines: 10, projectedSingleChars: 1000, actualChars: 10, actualUsd: 0.5, runs: 1 });
        expect(kept.costs().some(c => c.mode === 'single')).toBe(false);
        expect(kept.freezeBaseline(BASELINE_MIN_SINGLES)).toEqual(frozen);
    });

    it('runs when the team turns it on, with no flag, and keeps a required one on against --no-orchestrator, unavailable when the caps are reached', async () => {
        const team = (orchestrator: 'on' | 'required', extra = {}) => ConfigSchema.parse({ version: 1, review: { coverage: false, github_account: 'reviewer-account', reviewer: { enabled: true, reviewers: ['claude', 'cursor'], orchestrator, ...extra } } });
        const on = seenNow();
        expect((await runReviewer(repo, 'main', team('on'), fakes(judge(on, {}), on), () => undefined, { force: true })).mode).toMatchObject({ asked: 'orchestrator', source: 'team' });
        const required = seenNow();
        const kept = await runReviewer(repo, 'main', team('required'), fakes(judge(required, {}), required), () => undefined, { force: true, orchestrator: false });
        expect(kept.mode).toMatchObject({ ran: 'orchestrator' });
        expect(kept.mode?.refused).toContain('review orchestrator off (flag) refused: rigour.yml sets review.reviewer.orchestrator: required');
        // Required, and the caps already spent: unavailable, never a quieter review.
        const first = seenNow();
        await runReviewer(repo, 'main', team('required', { max_runs_per_day: 1 }), fakes(judge(first, {}), first), () => undefined, { force: true });
        const spent = seenNow();
        const none = await runReviewer(repo, 'main', team('required', { max_runs_per_day: 1 }), fakes(judge(spent, {}), spent), () => undefined, { force: true });
        expect(none.outcome).toBe('unavailable');
        expect(spent.prompts).toEqual([]);
        // Required, and the pass gives no verdict: unavailable, no single-judge fallback run.
        const few = seenNow();
        const short = await runReviewer(repo, 'main', team('required'), fakes(judge(few, { 'part-1.diff': 'fail' }), few), () => undefined, { force: true });
        expect(short.outcome).toBe('unavailable');
        expect(short.reason).toBe('0 of 1 passes returned, and rigour.yml requires the orchestrator: every part or no verdict (not reviewed: prior-points, correctness, cleanup)');
        expect(few.prompts).toHaveLength(1);
    });

    it('under required, reviews every part or gives no verdict, and runs one combined pass when the caps leave one run', async () => {
        const required = (extra = {}) => orch({ orchestrator: 'required', ...extra });
        bigChange();
        await credit(10_000_000);
        // The split runs; one part of several gives no verdict: unavailable, not a partial review.
        const split = seenNow();
        const partial = await runReviewer(repo, 'main', required(), fakes(judge(split, { 'part-2.diff': 'fail' }), split), () => undefined, { force: true });
        expect(split.prompts.length).toBeGreaterThan(2);
        expect(partial.outcome).toBe('unavailable');
        expect(partial.reason).toMatch(/requires the orchestrator: every part or no verdict \(not reviewed: part 2: /);
        // The caps leave one run, not every part: one combined pass, never unavailable for that.
        const capped = seenNow();
        const one = await runReviewer(repo, 'main', required({ max_runs_per_day: 100 }), fakes(judge(capped, {}), capped), () => undefined, { force: true });
        expect(one.outcome).toBe('passed');
        const spentSoFar = (await store()).spend().runs;
        const last = seenNow();
        const combined = await runReviewer(repo, 'main', required({ max_runs_per_day: spentSoFar + 1 }), fakes(judge(last, {}), last), () => undefined, { force: true });
        expect(last.prompts.map(passOf)).toEqual(['part-1.diff']);
        expect(combined.outcome).toBe('passed');
        expect(combined.mode?.specialists?.plan).toMatch(/^the caps leave one run, not \d+: one pass$/);
    });

    it('gives way to a team floor on the panel or the mode, and says so', async () => {
        const seen = seenNow();
        const floor = ConfigSchema.parse({ version: 1, review: { coverage: false, github_account: 'reviewer-account', reviewer: { enabled: true, reviewers: ['claude', 'cursor'], mode: 'full', mode_required: true } } });
        const result = await runReviewer(repo, 'main', floor, fakes(judge(seen, {}), seen), () => undefined, { orchestrator: true, force: true });
        expect(seen.prompts.map(passOf)).toEqual(['single', 'single']);
        expect(result.mode?.refused).toContain('orchestrator refused: rigour.yml requires the panel or the mode');
    });
});

describe('the routing switches together', () => {
    const LONE = { class: 'correctness', file: 'src/job.ts', line: 2, issue: 'returns before the lock', input: 'two runs', consequence: 'two emails', quote: 'return 1;', severity: 'blocking' };
    const isPass = (prompt: string) => prompt.includes('Your part of the diff is in');
    const sliceOf = (prompt: string) => /Your part of the diff is in\n(\S+)/.exec(prompt)?.[1]?.split(/[\\/]/).pop();
    /** Every switch on, two vendors, and a one-minute timeout, so a claude or cursor pass takes 30,000 characters. */
    const routed = (extra: Record<string, unknown> = {}) => ConfigSchema.parse({ version: 1, review: { coverage: false, github_account: 'reviewer-account', reviewer: {
        enabled: true, reviewers: ['claude', 'cursor'], mode: 'full', orchestrator: 'on', escalate: 'risk', tiers: { cheap: { claude: 'claude-haiku-4-5' } }, timeout_ms: 60_000, max_usd_per_day: 1000, max_usd_per_review: 100, ...extra } } });
    const store = async () => (await VerdictStore.open(repo, fakes(() => '', seenNow())))!;
    const big = (files = 24) => {
        for (let f = 0; f < files; f++) fs.writeFileSync(path.join(repo, `src/load${f}.ts`), `${Array.from({ length: 60 }, (_, i) => `export const load${f}x${i} = 'a constant of file ${f}, line ${i}';`).join('\n')}\n`);
        git('add', '-A');
        git('commit', '-qm', 'big');
    };
    type Reply = ReturnType<Parameters<typeof fakes>[0]>;
    const run = async (config: ReturnType<typeof routed>, { reply = () => JSON.stringify(EMPTY), pr = null, ...options }: { reply?: (name: string, prompt: string) => Reply; pr?: typeof PR | null; force?: boolean } = {}) => {
        const seen = seenNow();
        const said: string[] = [];
        const result = await runReviewer(repo, 'main', config, fakes(name => reply(name, seen.prompts.at(-1)!), seen, pr), message => said.push(message), options);
        const judges = seen.ran.map(command => (path.basename(command).startsWith('claude') ? 'claude' : 'cursor'));
        return { result, seen, said, judges, models: (seen.args ?? []).map(args => (args.includes('--model') ? args[args.indexOf('--model') + 1] : undefined)) };
    };

    it('reviews a change with no risk signal with one judge, on the cheap model, in one pass, and says so before and after', async () => {
        const { result, seen, said, judges, models } = await run(routed());
        expect(judges).toEqual(['claude']);
        expect(models).toEqual(['claude-haiku-4-5']);
        expect(isPass(seen.prompts[0])).toBe(true);
        const line = 'one judge on the cheap model (claude-haiku-4-5), one pass (correctness, cleanup): no risk signal';
        expect(said).toContain(`Rigour reviewer: route: ${line}`);
        expect(result.mode).toMatchObject({ asked: 'orchestrator', ran: 'orchestrator', route: { judges: 1, passes: 1, model: 'cheap', line } });
        expect(result.record?.route).toBe(line);
        expect(recordIntact(result.record!)).toBe(true);
        expect(recordLines(result.record!)).toContain(`Route: ${line}.`);
        expect((await store()).costs().at(-1)).toMatchObject({ mode: 'orchestrator', runs: 1, tier: 'cheap' });
    });

    it("gives a risky change a second judge on the same parts, on the team's model, and merges what they find", async () => {
        const { result, seen, judges, models } = await run(routed(), { pr: PR, reply: () => JSON.stringify({ ...EMPTY, findings: [LONE] }) });
        expect(judges.sort()).toEqual(['claude', 'cursor']);
        expect(seen.prompts.every(isPass)).toBe(true);
        expect(models).not.toContain('claude-haiku-4-5');
        expect(result.reviewers).toEqual(['claude', 'cursor']);
        expect(result.mode?.route?.line).toBe("2 judges on the team's model, one pass each (prior-points, correctness, cleanup): 1 human review(s) to check");
        expect(result.mode?.specialists?.passes.map(p => p.judge).sort()).toEqual(['claude', 'cursor']);
        expect(result.mode?.specialists?.returned).toHaveLength(1);
        expect(result.items).toHaveLength(1);
        const row = (await store()).costs().at(-1)!;
        expect(row).toMatchObject({ mode: 'orchestrator', runs: 2 });
        expect(row.tier).toBeUndefined(); // a second judge is not the cheap model's cost
    });

    it('decides as a panel where one is asked for: a finding the other judge disproves does not block', async () => {
        const reply = (name: string, prompt: string) => {
            if (!prompt.includes('The other\nreviewer raised')) return JSON.stringify({ ...EMPTY, findings: name === 'cursor' ? [LONE] : [] });
            const ids = [...prompt.matchAll(/"id": "([0-9a-f]+)"/g)].map(m => m[1]);
            return JSON.stringify({ answers: ids.map(id => ({ id, call: 'refute', evidence: 'src/job.ts:2 the caller holds the lock', quote: 'return 1;' })) });
        };
        const { result, judges } = await run(routed({ panel: 'on', second_look: 'on' }), { pr: PR, reply });
        expect(judges.slice(0, 2).sort()).toEqual(['claude', 'cursor']);
        expect(judges.slice(2)).toEqual(['claude']); // the one cross-examination, and no second look beside it
        expect(result.outcome).toBe('passed');
        expect(result.disputed.map(i => i.issue)).toEqual([LONE.issue]);
        expect(result.panel?.[0]).toMatchObject({ judges: ['cursor'], calls: { cursor: 'raised', claude: 'refute' } });
    });

    it("splits a change too large for one run for a user with no history, and gives the passes no more than the review's cap together", async () => {
        big();
        expect((await store()).costs()).toEqual([]);
        const { result, seen } = await run(routed({ max_usd_per_review: 2 }));
        const passes = result.mode!.route!.passes;
        expect(passes).toBeGreaterThan(1);
        expect(new Set(seen.prompts.map(sliceOf)).size).toBe(passes);
        for (const pass of result.mode!.specialists!.passes) expect(pass.chars).toBeLessThanOrEqual(passLimit('claude', 60_000));
        const budgets = (seen.args ?? []).filter(args => args.includes('--max-budget-usd')).map(args => Number(args[args.indexOf('--max-budget-usd') + 1]));
        expect(budgets.length).toBeGreaterThan(1);
        expect(budgets.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(2);
        expect(result.record?.route).toContain(`over the judge's limit: ${passes} parts`);
        // The orchestrator alone still waits for savings.
        const alone = await run(routed({ escalate: 'always', tiers: {} }), { force: true });
        expect(alone.seen.prompts).toHaveLength(1);
        expect(alone.result.mode?.specialists?.plan).toMatch(/ledger .*: one pass$/);
    });

    it('stands on the judge that answered when the other gives nothing, and says so', async () => {
        const down = (name: string) => (name === 'cursor' ? { exitCode: 1, stdout: '', stderr: 'crashed' } : JSON.stringify({ ...EMPTY, findings: [LONE] }));
        const { result, seen } = await run(routed({ panel: 'on' }), { pr: PR, reply: down });
        expect(seen.prompts).toHaveLength(2); // no retry, no other judge
        expect(result.outcome).toBe('findings'); // one judge left is no panel: what it found blocks
        expect(result.reviewers).toEqual(['claude']);
        expect(result.mode?.degraded).toMatch(/cursor gave no verdict \(.*no answer \(exit 1\).*\); claude judged without it/);
        expect(result.record?.route).toMatch(/; then no verdict from cursor$/);
    });

    it("asks one judge for the whole change when no judge answers its parts, on the team's model where the cheap one failed", async () => {
        const failing = (_: string, prompt: string) => (isPass(prompt) ? 'no verdict here' : JSON.stringify(EMPTY));
        const quiet = await run(routed(), { reply: failing });
        expect(quiet.models).toEqual(['claude-haiku-4-5', undefined]);
        expect(quiet.result).toMatchObject({ outcome: 'passed', mode: { ran: 'single', tier: { escalated: expect.stringContaining('no valid verdict from the cheap model') } } });
        expect(quiet.result.record?.route).toContain("; then one judge for the whole change on the team's model (0 of 1 passes returned)");
        const risky = await run(routed(), { pr: PR, reply: failing, force: true });
        expect(risky.judges.slice(0, 2).sort()).toEqual(['claude', 'cursor']);
        expect(risky.judges.slice(2)).toEqual(['claude']); // once, not once per judge
        expect(risky.result.mode?.specialists?.fallback).toBe('0 of 2 passes returned');
    });

    it('under a required orchestrator, a part no judge returned is no verdict, and one judge down is not', async () => {
        const required = routed({ orchestrator: 'required' });
        const oneDown = await run(required, { pr: PR, reply: name => (name === 'claude' ? { exitCode: 1, stdout: '', stderr: 'crashed' } : JSON.stringify(EMPTY)) });
        expect(oneDown.result.outcome).toBe('passed');
        expect(oneDown.result.reviewers).toEqual(['cursor']);
        const bothDown = await run(required, { pr: PR, reply: () => ({ exitCode: 1, stdout: '', stderr: 'crashed' }), force: true });
        expect(bothDown.result).toMatchObject({ outcome: 'unavailable', reason: expect.stringContaining('0 of 2 passes returned, and rigour.yml requires the orchestrator') });
        expect(bothDown.seen.prompts).toHaveLength(2);
    });

    it('keeps a review the caps cut short only until they leave room for all of it', async () => {
        big();
        const cut = await run(routed({ max_runs_per_day: 1 }));
        expect(cut.seen.prompts).toHaveLength(1);
        expect(cut.result.record?.route).toMatch(/the caps leave 1 run\(s\), not \d: one judge, one pass$/);
        const again = await run(routed({ max_runs_per_day: 1 }));
        expect(again.seen.prompts).toEqual([]);
        expect(again.result).toMatchObject({ cached: true, mode: { route: { needs: { runs: expect.any(Number) } } } });
        const room = await run(routed({ max_runs_per_day: 40 }));
        expect(room.result.cached).toBe(false);
        expect(room.seen.prompts.length).toBeGreaterThan(1);
        expect(room.result.mode?.route?.needs).toBeUndefined();
        expect((await run(routed({ max_runs_per_day: 40 }))).seen.prompts).toEqual([]); // and that one is the answer from then on
    });

    it('still owes the whole of a cut review after a small push took its place', async () => {
        big();
        const cut = await run(routed({ max_runs_per_day: 1 }));
        const { needs } = cut.result.mode!.route!;
        fs.appendFileSync(path.join(repo, 'src/load0.ts'), 'export const added = 1;\n');
        git('commit', '-qam', 'small');
        const small = await run(routed({ max_runs_per_day: 2 }));
        expect(small.result).toMatchObject({ scope: 'delta', mode: { route: { needs } } });
        const room = await run(routed({ max_runs_per_day: 40 }));
        expect(room.result).toMatchObject({ cached: false, scope: 'full', why: 'the caps cut the last review short' });
        expect(room.seen.prompts.length).toBeGreaterThan(1);
        expect(room.result.mode?.route?.needs).toBeUndefined();
    });

    it("never answers for another commit's same content from a review the caps cut short", async () => {
        big();
        await run(routed({ max_usd_per_review: 0.02 }));
        git('commit', '-q', '--amend', '-m', 'big, still short');
        expect((await run(routed({ max_usd_per_review: 0.02 }))).result).toMatchObject({ cache: 'content' }); // as short as the first: not paid for again
        git('commit', '-q', '--amend', '-m', 'big, reworded');
        const whole = await run(routed());
        expect(whole.seen.prompts.length).toBeGreaterThan(1);
        git('commit', '-q', '--amend', '-m', 'big, reworded again');
        const spent = (await store()).spend().runs;
        const reused = await run(routed({ max_runs_per_day: spent + 1 })); // the caps would cut a new one
        expect(reused.seen.prompts).toEqual([]);
        expect(reused.result).toMatchObject({ cache: 'content' });
        expect(reused.result.mode?.route?.passes).toBe(whole.result.mode?.route?.passes);
        expect(reused.result.reviewers).toEqual(whole.result.reviewers);
    });

    it('never answers with a verdict from the cheap model once tiering is off, or on another model', async () => {
        const single = (cheap: Record<string, string>) => routed({ orchestrator: 'off', mode: 'single', escalate: 'always', tiers: { cheap } });
        expect((await run(single({ claude: 'claude-haiku-4-5' }))).models).toEqual(['claude-haiku-4-5']);
        expect((await run(single({ claude: 'claude-haiku-4-5' }))).models).toEqual([]);
        expect((await run(single({ claude: 'claude-haiku-5-5' }))).models).toEqual(['claude-haiku-5-5']);
        expect((await run(single({}))).models).toEqual([undefined]);
    });

    it('reviews only the new commits, in one pass, after a split', async () => {
        big();
        await run(routed());
        fs.writeFileSync(path.join(repo, 'src/late.ts'), 'export const late = 1;\n');
        git('add', '-A');
        git('commit', '-qm', 'late');
        let slice = '';
        const next = await run(routed(), { reply: (_, prompt) => {
            slice = fs.readFileSync(/Your part of the diff is in\n(\S+)/.exec(prompt)![1], 'utf8');
            return JSON.stringify(EMPTY);
        } });
        expect(next.result.scope).toBe('delta');
        expect(next.seen.prompts).toHaveLength(1);
        expect(slice).toContain('src/late.ts');
        expect(slice).not.toContain('src/load0.ts');
    });

    it('counts a tiered review by the one judge escalate: risk left, so tiering can still turn itself off', async () => {
        const { result, models } = await run(routed({ orchestrator: 'off' }));
        expect(models).toEqual(['claude-haiku-4-5']);
        expect(result.mode).toMatchObject({ asked: 'full', ran: 'single', route: { line: 'one judge on the cheap model (claude-haiku-4-5): no risk signal' } });
        expect((await store()).costs().at(-1)).toMatchObject({ mode: 'single', runs: 1, tier: 'cheap' });
    });

    it('says nothing of a route with every switch off', async () => {
        const { result, said } = await run(routed({ orchestrator: 'off', escalate: 'always', tiers: {}, mode: 'single' }));
        expect(result.mode?.route).toBeUndefined();
        expect(result.record).not.toHaveProperty('route');
        expect(said.join('\n')).not.toContain('route:');
    });
});

describe('the content cache', () => {
    it('reuses a verdict for the same content on another commit, and reviews again when the base under a file it cites moved', async () => {
        // The judge cites a.ts (on the base, not in the change) and src/job.ts (the change).
        const reply = JSON.stringify({ ...EMPTY, findings: [
            { class: 'correctness', file: 'a.ts', line: 1, issue: 'a is exported twice', input: 'x', consequence: 'y', quote: 'export const a = 1;', severity: 'should-fix' },
            { class: 'correctness', file: 'src/job.ts', line: 2, issue: 'returns before the lock', input: 'two runs', consequence: 'two emails', quote: 'return 1;', severity: 'blocking' },
        ] });
        const run = async () => {
            const seen = seenNow();
            const result = await runReviewer(repo, 'main', config, fakes(() => reply, seen), () => undefined);
            return { result, runs: seen.prompts.length };
        };
        const store = async () => (await VerdictStore.open(repo, fakes(() => '', seenNow())))!;
        expect((await run()).runs).toBe(1);
        // An amend: a new commit, the same content.
        git('commit', '-q', '--amend', '-m', 'job, reworded');
        const amended = await run();
        expect(amended.runs).toBe(0);
        expect(amended.result).toMatchObject({ cached: true, cache: 'content', why: expect.stringMatching(/^same content as the verdict on [0-9a-f]{9}$/) });
        expect(amended.result.items.map(i => i.file)).toEqual(['src/job.ts']);
        expect((await store()).costs().at(-1)).toMatchObject({ runs: 0, actualUsd: 0, cache: 'content' });
        // The base moves under a file nothing cites: still the same review.
        git('checkout', '-q', 'main');
        fs.writeFileSync(path.join(repo, 'b.ts'), 'export const b = 1;\n');
        git('add', '-A');
        git('commit', '-qm', 'b');
        git('checkout', '-q', 'feature');
        git('rebase', '-q', 'main');
        expect((await run()).runs).toBe(0);
        // The base moves under a.ts, which the verdict cites: reviewed again.
        git('checkout', '-q', 'main');
        fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 2;\n');
        git('add', '-A');
        git('commit', '-qm', 'a changed');
        git('checkout', '-q', 'feature');
        git('rebase', '-q', 'main');
        const moved = await run();
        expect(moved.runs).toBe(1);
        expect(moved.result.cache).toBeUndefined();
    });
});

describe('cheap-model-first tiering', () => {
    const tiered = ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude'], tiers: { cheap: { claude: 'cheap-model' } } } } });
    const modelArg = (seen: Seen, i: number) => { const args = seen.args![i]; const at = args.indexOf('--model'); return at >= 0 ? args[at + 1] : undefined; };

    it('runs the cheap model on a change with no risk signal, and records the tier on the review and its cost row', async () => {
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', tiered, fakes(() => JSON.stringify(EMPTY), seen, null), () => undefined, { force: true });
        expect(result.mode?.tier).toMatchObject({ tier: 'cheap', model: 'cheap-model' });
        expect(modelArg(seen, 0)).toBe('cheap-model');
        expect((await (await VerdictStore.open(repo, fakes(() => '', seenNow())))!.costs()).at(-1)).toMatchObject({ tier: 'cheap', runs: 1 });
    });

    it('runs the team\'s model when the pull request has human reviews to check', async () => {
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', tiered, fakes(() => JSON.stringify(EMPTY), seen), () => undefined, { force: true });
        expect(result.mode?.tier).toMatchObject({ tier: 'strong', why: expect.stringContaining('human review') });
        expect(modelArg(seen, 0)).toBeUndefined();
    });

    it('retries a cheap model\'s answer that is not a verdict on the team\'s model, and says so', async () => {
        const seen = seenNow();
        let calls = 0;
        const result = await runReviewer(repo, 'main', tiered, fakes(() => (calls++ === 0 ? 'not json' : JSON.stringify(EMPTY)), seen, null), () => undefined, { force: true });
        expect([modelArg(seen, 0), modelArg(seen, 1)]).toEqual(['cheap-model', undefined]);
        expect(result.outcome).toBe('passed');
        expect(result.mode?.tier?.escalated).toContain('retried on the team');
    });

    it('is off without a cheap model', async () => {
        const result = await runReviewer(repo, 'main', ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude'] } } }), fakes(() => JSON.stringify(EMPTY), seenNow(), null), () => undefined, { force: true });
        expect(result.mode?.tier).toBeUndefined();
    });
});

describe('the steps the reviewer is given', () => {
    it('puts the general review right after prior points, and asks for the data passes only when the change touches data', async () => {
        const seen = seenNow();
        await runReviewer(repo, 'main', ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude'] } } }), fakes(() => JSON.stringify(EMPTY), seen, null), () => undefined, { force: true });
        expect(seen.prompts[0]).toContain('2. Review the diff the way this code\'s human reviewers do.');
        // src/job.ts returns a constant: no read, no write, so no read trace or journey. Nested scans apply to any code.
        expect(seen.prompts[0]).not.toContain('Read trace.');
        expect(seen.prompts[0]).not.toContain('Journey.');
        expect(seen.prompts[0]).toContain('Complexity.');
        expect(seen.prompts[0]).toContain('Sibling parity.');
    });
});

describe('a review asked to find everything', () => {
    const LOCK = { class: 'correctness', severity: 'blocking', file: 'src/job.ts', line: 1, issue: 'returns before the lock', input: 'two runs', quote: 'export function job() {', consequence: 'two emails' };
    const points = Array.from({ length: 7 }, (_, n) => ({ class: 'review', severity: 'should', file: 'src/job.ts', line: 2, issue: `point ${n}`, quote: '    return 1;', confidence: n / 10 }));
    const findings = [LOCK, { ...LOCK, severity: 'should', issue: 'a name that misleads' }, { ...LOCK, issue: 'not in the code', quote: 'return 99;' }, ...points];
    const listed = (reviewer: Record<string, unknown> = {}) => ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude'], max_usd_per_day: 1000, ...reviewer } } });
    const run = async (options: object, reviewer: Record<string, unknown> = {}) => {
        const seen = seenNow();
        return { seen, result: await runReviewer(repo, 'main', listed(reviewer), fakes(() => JSON.stringify({ ...EMPTY, findings }), seen, null), () => undefined, options) };
    };

    it('reports every point with how sure Rigour is of it, and blocks nothing', async () => {
        const { seen, result } = await run({ findEverything: true });
        expect(seen.prompts[0]).toContain('Find everything.');
        expect(seen.prompts[0]).toContain('Report every one, the most confident first');
        expect(seen.prompts[0]).not.toContain('trade-offs you would not request');
        const all = everyPoint(result);
        expect(all.filter(p => p.tier === 'review')).toHaveLength(7);
        expect(all.filter(p => p.tier !== 'review').map(p => [p.tier, p.issue])).toEqual([['blocking', LOCK.issue], ['should', 'a name that misleads'], ['unverified', 'not in the code']]);
        expect(reviewerBlocks(result)).toBe(false);
        // A review that blocks never answers from this one, nor this one from it.
        const usual = await run({});
        expect(usual.seen.prompts).toHaveLength(1);
        expect(reviewerBlocks(usual.result)).toBe(true);
    });

    it('still fails with no verdict', async () => {
        const result = await runReviewer(repo, 'main', listed(), fakes(() => 'no', seenNow(), null), () => undefined, { findEverything: true });
        expect(reviewerBlocks(result)).toBe(true);
    });

    it('gives the short prompt where the team sets it, and the steps to an orchestrated review, which divides them', async () => {
        const short = await run({}, { prompt: 'short' });
        expect(short.seen.prompts[0]).toContain('working in whatever order you find best');
        expect(short.seen.prompts[0]).not.toContain('Read trace.');
        expect(short.result.mode?.prompt).toBe('short');
        expect((await run({})).seen.prompts).toHaveLength(1); // another prompt, another verdict
        const divided = await run({ orchestrator: true, force: true }, { prompt: 'short' });
        expect(divided.seen.prompts[0]).toContain('Prior points.');
        expect(divided.result.mode?.caveats?.join()).toContain('the orchestrator divides the steps');
    });
});

describe('review points', () => {
    const pointing = (on: boolean) => ConfigSchema.parse({ version: 1, review: { coverage: false, review_points: on, reviewer: { enabled: true, reviewers: ['claude'] } } });
    const answer = JSON.stringify({ ...EMPTY, findings: [{ class: 'review', severity: 'should', file: 'src/job.ts', line: 2, issue: 'a constant behind a function call', quote: '    return 1;', suggestion: 'export the constant', confidence: 0.6, input: '', consequence: '' }] });

    it('asks for them, shows them and never blocks on them', async () => {
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', pointing(true), fakes(() => answer, seen, null), () => undefined, { force: true });
        expect(seen.prompts[0]).toContain('Review points.');
        expect(result.outcome).toBe('passed');
        expect(result.reviewPoints).toEqual([expect.objectContaining({ issue: 'a constant behind a function call', suggestion: 'export the constant' })]);
        expect(recordLines(result.record!).join('\n')).toContain('Review points, never blocking: 1.');
    });

    it('asks for and shows as many as the team sets', async () => {
        const seen = seenNow();
        const config = pointing(true);
        config.review!.max_review_points = 2;
        const three = JSON.stringify({ ...EMPTY, findings: [1, 2, 3].map(n => ({ class: 'review', severity: 'should', file: 'src/job.ts', line: 2, issue: `point ${n}`, quote: '    return 1;', confidence: n / 10 })) });
        const result = await runReviewer(repo, 'main', config, fakes(() => three, seen, null), () => undefined, { force: true });
        expect(seen.prompts[0]).toContain('Report at most 2, the most confident first');
        expect(result.reviewPoints?.map(p => p.issue)).toEqual(['point 3', 'point 2']);
        expect(result.reviewPointsHidden).toBe(1);
    });

    it('are off by default, with coverage: the judge is asked for neither', async () => {
        const seen = seenNow();
        await runReviewer(repo, 'main', ConfigSchema.parse({ version: 1, review: { reviewer: { enabled: true, reviewers: ['claude'] } } }), fakes(() => JSON.stringify(EMPTY), seen, null), () => undefined, { force: true });
        expect(seen.prompts[0]).not.toContain('Review points.');
        expect(seen.prompts[0]).not.toContain('Coverage.');
    });

    it('neither asks for them nor hears them when the team turns them off', async () => {
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', pointing(false), fakes(() => answer, seen, null), () => undefined, { force: true });
        expect(seen.prompts[0]).not.toContain('Review points.');
        expect(result.reviewPoints).toEqual([]);
    });
});

describe('coverage: every changed unit accounted for', () => {
    const covering = ConfigSchema.parse({ version: 1, review: { coverage: true, reviewer: { enabled: true, reviewers: ['claude'] } } });
    const fine = { file: 'src/job.ts', unit: 'job', status: 'fine', note: 'returns a constant; no input, nothing to check' };

    it('gives the reviewer the changed units and keeps its account of each', async () => {
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', covering, fakes(() => JSON.stringify({ ...EMPTY, functions: [fine] }), seen, null), () => undefined, { force: true });
        expect(seen.prompts).toHaveLength(1);
        expect(seen.prompts[0]).toContain('changed-units.txt');
        expect(seen.prompts[0]).toContain('"functions":[');
        expect(result.coverage).toEqual({ units: 1, notOffered: 0, accounted: 1, notReviewed: [], followUp: false });
    });

    it('asks once more about a unit the answer left out, and counts what that run finds', async () => {
        const seen = seenNow();
        let calls = 0;
        const result = await runReviewer(repo, 'main', covering, fakes(() => JSON.stringify(calls++ === 0 ? EMPTY : { prior_points: [], reads: [], findings: [], functions: [fine] }), seen, null), () => undefined, { force: true });
        expect(seen.prompts).toHaveLength(2);
        expect(seen.prompts[1]).toContain('src/job.ts :: job');
        expect(result.coverage).toMatchObject({ units: 1, accounted: 1, notReviewed: [], followUp: true });
        expect(result.record?.judges.map(j => j.reviewer)).toContain('claude coverage');
    });

    it('does not count a "finding" entry with no finding behind it: asks again, then says not reviewed', async () => {
        const seen = seenNow();
        const claimed = { ...EMPTY, functions: [{ file: 'src/job.ts', unit: 'job', status: 'finding', note: 'the unbounded read' }] };
        const result = await runReviewer(repo, 'main', covering, fakes(() => JSON.stringify(claimed), seen, null), () => undefined, { force: true });
        expect(seen.prompts).toHaveLength(2);
        expect(result.coverage).toMatchObject({ accounted: 0, notReviewed: ['src/job.ts :: job'], followUp: true });
    });

    it('says a unit was not reviewed when the follow-up leaves it out too, never that it passed', async () => {
        const result = await runReviewer(repo, 'main', covering, fakes(() => JSON.stringify(EMPTY), seenNow(), null), () => undefined, { force: true });
        expect(result.coverage).toMatchObject({ units: 1, accounted: 0, notReviewed: ['src/job.ts :: job'], followUp: true });
        expect(recordLines(result.record!).join('\n')).toContain('Accounted for 0 of 1 changed unit; not reviewed: src/job.ts :: job.');
    });
});

describe('choosing reviewers', () => {
    it('runs the newest installed copy of a CLI, not the first on PATH', async () => {
        const seen = seenNow();
        const older = installFake(bins[0], 'claude');
        const newer = installFake(bins[1], 'claude');
        seen.versions = { [older]: '2.0.34 (Claude Code)', [newer]: '2.1.289 (Claude Code)' };
        const result = await runReviewer(repo, 'main', config, fakes(() => JSON.stringify(EMPTY), seen), () => undefined);
        expect(result.outcome).toBe('passed');
        expect(seen.ran).toEqual([newer]);
    });

    it('reads the vendors on the trailers, prefers another one in cross mode, and pairs two vendors in full mode', () => {
        const authors = vendorsOf('Claude Opus <noreply@example.com>\n');
        expect([...authors]).toEqual(['anthropic']);
        const installed = new Set(['claude', 'cursor', 'codex'] as const);
        expect(selectReviewers(['claude', 'cursor', 'codex'], 'single', authors, installed)).toEqual(['claude']);
        expect(selectReviewers(['claude', 'cursor', 'codex'], 'cross', authors, installed)).toEqual(['cursor']);
        expect(selectReviewers(['claude', 'cursor', 'codex'], 'full', authors, installed)).toEqual(['cursor', 'claude']);
        expect(selectReviewers(['claude', 'cursor'], 'cross', authors, new Set(['claude'] as const))).toEqual(['claude']); // falls back to what is installed
        expect(selectReviewers(['claude'], 'full', new Set(), new Set())).toEqual([]);
    });
});

describe('verdicts', () => {
    it('finds the verdict when the reviewer wraps it in a summary or a code fence, and refuses prose', () => {
        const verdict = JSON.stringify(EMPTY);
        for (const text of [`## Summary\nAll checked.\n\n\`\`\`json\n${verdict}\n\`\`\`\nDone.`, `Notes first.\n${verdict}\nThat is all {see above}.`]) {
            expect(parseVerdict(text, true, 'claude', {})).toMatchObject({ verdict: { prior_points: [{ point: 'lock before read' }], reviewer: 'claude' } });
        }
        expect(parseVerdict('Looks good to me!', false, 'claude', {})).toMatchObject({ error: expect.stringContaining('no valid verdict') });
        expect(parseVerdict(JSON.stringify({ ...EMPTY, prior_points: [] }), true, 'claude', {})).toEqual({ error: 'claude did not report on the human reviews' });
    });

    it('keeps the journey, sibling parity and claims as working notes, never blocks, and reads a verdict cached before they existed', () => {
        const verdict = {
            ...EMPTY,
            journey: [
                { file: 'src/w.ts', line: 4, what: 'stamps sent_at', cleared_by: null, retry_safe: false, overlap_safe: true, can_move_back: true, keys: [{ name: 'dedupeKey', inputs: 'updated_at', stable_under_edit: false }] },
                { file: 'src/w.ts', line: 9, what: 'caches the token', cleared_by: 'ttl', retry_safe: true, overlap_safe: true, can_move_back: null },
            ],
            siblings: [
                { changed: 'src/a/run.ts:3', sibling: 'src/b/run.ts:7', needs_same_change: true, has_it: false, why: 'same lock' },
                { changed: 'src/a/run.ts:3', sibling: 'src/c/run.ts:2', needs_same_change: true, has_it: true },
                { changed: 'src/a/run.ts:3', sibling: 'src/d/run.ts:2', needs_same_change: false, has_it: false },
            ],
            claims: [
                { source: 'description', claim: 'at worst one email', file: 'src/w.ts', line: 12, holds: false, evidence: 'loop sends per row' },
                { source: 'comment', claim: 'runs daily', file: 'src/cron.ts', line: 1, holds: true },
            ],
        };
        const { open, notes } = account(verdict as Verdict, undefined, () => true);
        expect(open).toEqual([]);
        expect(notes.map(i => `${i.kind} ${i.class} ${i.file}:${i.line}`)).toEqual([
            'journey correctness src/w.ts:4', 'journey correctness src/w.ts:4', 'journey correctness src/w.ts:4',
            'sibling correctness src/b/run.ts:7', 'claim stale-claim src/w.ts:12',
        ]);
        expect(notes[3].issue).toContain('needs the same change as src/a/run.ts:3: same lock');
        const cached = { ...EMPTY } as Partial<Verdict>;
        delete cached.journey; delete cached.siblings; delete cached.claims;
        expect(account(cached as Verdict, undefined, () => true).open).toEqual([]);
        expect(mergeVerdicts([cached as Verdict, { ...verdict, reviewer: 'codex' } as Verdict]).claims).toHaveLength(2);
    });

    it('keeps a goal item one should-fix across judges, even when two judges both say it is not met', () => {
        const goal = (reviewer: string) => ({ ...EMPTY, reviewer, goal: [{ item: 'runs once a day', met: false, file: 'src/job.ts', line: 2, quote: 'return 1;' }] }) as Verdict;
        const merged = mergeVerdicts([goal('claude'), goal('codex')]);
        expect(merged.goal).toHaveLength(2);
        const { open, advisory } = account(merged, undefined, checkoutVerifier(repo));
        expect(open).toEqual([]);
        expect(advisory.map(i => [i.kind, i.reviewer])).toEqual([['goal', 'claude+codex']]); // one item, naming both judges
        const cached = { ...EMPTY } as Verdict; // a verdict from before the goal step has none
        expect(account(cached, undefined, () => true).advisory).toEqual([]);
    });

    it('shows review points with a checked quote, never as a block, at most five, the most confident first', () => {
        const verify = checkoutVerifier(repo);
        const point = (n: number, confidence: number, quote = '    return 1;') => ({ class: 'review', severity: 'should', file: 'src/job.ts', line: 2, issue: `point ${n}`, quote, suggestion: `change ${n}`, confidence, input: '', consequence: '' });
        const seven = [0.2, 0.9, 0.5, 0.7, 0.1, 0.8, 0.3].map((c, i) => point(i, c));
        const accounted = account({ ...EMPTY, prior_points: [], findings: [...seven, point(9, 1, 'return 99;')] } as Verdict, undefined, verify);
        expect(accounted.open).toEqual([]);
        expect(accounted.reviewPoints?.map(p => p.confidence)).toEqual([0.9, 0.8, 0.7, 0.5, 0.3]);
        expect(accounted.reviewPoints?.[0]).toMatchObject({ class: 'review', suggestion: 'change 1' });
        expect(accounted.reviewPointsHidden).toBe(2);
        // A quote that is not the code at the line: unverified, never shown as a point.
        expect(accounted.unverified.map(u => u.issue)).toEqual(['point 9']);
    });

    it('shows a review point only about code the change touches: a changed line, or inside a changed unit', () => {
        fs.writeFileSync(path.join(repo, 'src/long.ts'), Array.from({ length: 40 }, (_, i) => `export const v${i + 1} = ${i + 1};`).join('\n') + '\n');
        const verify = checkoutVerifier(repo);
        const at = (line: number) => ({ class: 'review', severity: 'should', file: 'src/long.ts', line, issue: `point at ${line}`, quote: `export const v${line} = ${line};`, suggestion: 's', confidence: 0.5, input: '', consequence: '' });
        const prior = { approvals: [], inCheckout: () => undefined, changed: new Map([['src/long.ts', new Set([5])]]), units: [{ file: 'src/long.ts', start: 18, end: 24 }] };
        const accounted = account({ ...EMPTY, prior_points: [], findings: [at(5), at(21), at(35)] } as Verdict, undefined, verify, prior);
        expect(accounted.reviewPoints?.map(p => p.line)).toEqual([5, 21]);
        expect(accounted.reviewPointsOutside).toBe(1);
    });

    it('blocks on a finding only when the code it quotes is at the line it names, and never carries an old working note as a block', () => {
        const verify = checkoutVerifier(repo);
        const at = (quote?: string, line = 2) => account({ ...EMPTY, prior_points: [], findings: [{ class: 'correctness', file: 'src/job.ts', line, issue: 'returns before the lock', input: 'two runs at once', consequence: 'two emails', ...(quote === undefined ? {} : { quote }) }] } as Verdict, undefined, verify);
        expect(at('    return 1;').open).toHaveLength(1);
        expect(at('return   1;').open).toHaveLength(1); // whitespace aside
        expect(at('return 1;', 9)).toMatchObject({ open: [], unverified: [expect.objectContaining({ issue: 'returns before the lock' })] }); // past the end
        expect(at('return 99;')).toMatchObject({ open: [], unverified: [expect.anything()] }); // not in the file
        expect(at()).toMatchObject({ open: [], unverified: [expect.anything()] }); // no quote at all
        const old = { id: 'r1', kind: 'read' as const, class: 'production-cost', file: 'src/q.ts', line: 3, issue: 'window not bounded' };
        const carried = account({ ...EMPTY, prior_points: [] } as Verdict, [old], verify);
        expect(carried).toMatchObject({ open: [], notes: [expect.objectContaining({ id: 'r1' })] });
    });

    it('shows a team lesson the change repeats as a note, never a block on its own', () => {
        const verdict = { ...EMPTY, lessons: [
            { lesson: 'Regenerate the API client after changing the schema.', applies: true, file: 'src/schema.ts', line: 3, evidence: 'schema.ts changed, client not' },
            { lesson: 'Paginate with keyset.', applies: false, file: 'src/scan.ts', line: 9 },
        ] } as unknown as Verdict;
        const { open, notes } = account(verdict, undefined, () => true);
        expect(open).toEqual([]);
        expect(notes.map(n => [n.kind, n.class, n.issue])).toEqual([['lesson', 'team-lesson', 'repeats a team lesson: Regenerate the API client after changing the schema.']]);
    });

    it('blocks only on what it can show: a quoted open human point, a blocking finding, never a missing thing that is there or a point a human accepted', () => {
        const verify = checkoutVerifier(repo);
        const decide = (v: Partial<Verdict>) => account({ ...EMPTY, prior_points: [], ...v } as Verdict, undefined, verify);
        const open = { point: 'take the lock before the first read', severity: 'blocking' as const, resolved: false };
        expect(decide({ prior_points: [{ ...open, file: 'src/job.ts', line: 2, quote: 'return 1;' }] }).open).toHaveLength(1);
        expect(decide({ prior_points: [open] })).toMatchObject({ open: [], unverified: [expect.objectContaining({ kind: 'prior' })] }); // a later commit may have done it: no quote, no block
        const finding = { class: 'correctness', file: 'src/job.ts', line: 2, issue: 'job never closes the connection', input: 'every run', consequence: 'one connection leaks per run', quote: 'return 1;' };
        expect(decide({ findings: [{ ...finding, absent: 'return 1' }] })).toMatchObject({ open: [], unverified: [expect.anything()] }); // "missing", but the file has it
        expect(decide({ findings: [{ ...finding, absent: 'conn.close(' }] }).open).toHaveLength(1);
        expect(decide({ findings: [{ ...finding, severity: 'should' }] })).toMatchObject({ open: [], advisory: [expect.anything()], unverified: [] }); // a verified should-fix: shown
        expect(decide({ findings: [{ ...finding, severity: 'should', quote: 'return 99;' }] })).toMatchObject({ open: [], advisory: [], unverified: [expect.anything()] }); // a should-fix it cannot show: not a claim worth time
        const accepted = { point: 'job never closes the connection after the read', severity: 'non-blocking' as const, resolved: false };
        expect(decide({ prior_points: [accepted], findings: [finding] })).toMatchObject({ open: [], advisory: [expect.anything()] }); // a human raised it and accepted it
    });

    it('blocks on a broken requirement rule only with its quote, shows broken guidance, and takes the rule\'s words from what Rigour served', () => {
        const verify = checkoutVerifier(repo);
        const served = [
            { id: 'r1', source: 'AGENTS.md', text: 'Every job must take the lock before its first read.', requirement: true },
            { id: 'r2', source: 'AGENTS.md', text: 'Prefer small functions.', requirement: false },
        ];
        const judged = (answers: object[]) => {
            const verdict = { ...EMPTY, prior_points: [], rules: answers } as unknown as Verdict;
            attachServedRules(verdict, served);
            return { verdict, ...account(verdict, undefined, verify) };
        };
        const broken = judged([{ id: 'r1', status: 'broken', file: 'src/job.ts', line: 2, quote: 'return 1;', evidence: 'no lock before the read' }]);
        expect(broken.open.map(i => [i.kind, i.class, i.issue, i.evidence])).toEqual([['rule', 'repo-rule', 'Every job must take the lock before its first read.', 'breaks a rule this repository wrote for itself (AGENTS.md): no lock before the read']]);
        expect(judged([{ id: 'r1', status: 'broken', file: 'src/job.ts', line: 2 }])).toMatchObject({ open: [], unverified: [expect.objectContaining({ kind: 'rule' })] }); // no quote: not shown as a block
        expect(judged([{ id: 'r2', status: 'broken', file: 'src/job.ts', line: 2, quote: 'return 1;' }])).toMatchObject({ open: [], advisory: [expect.objectContaining({ class: 'repo-rule' })] }); // guidance: shown, never a block
        expect(judged([{ id: 'r1', status: 'followed' }, { id: 'r1', status: 'not-applicable' }])).toMatchObject({ open: [], notes: [], advisory: [], unverified: [] });
        const unknown = judged([{ id: 'made-up', status: 'broken', file: 'src/job.ts', line: 2, quote: 'return 1;', rule: 'a rule the judge invented', requirement: true }]);
        expect(unknown.verdict.rules).toEqual([]); // an answer naming no served rule is dropped, whatever it claims
        expect(unknown.open).toEqual([]);
    });

    it("shows the same point found in several places as one item with every location; a judge item on a human point's lines folds into it, and human points never merge", () => {
        const scan = (file: string, line: number, quote: string) => ({ class: 'production-cost', file, line, issue: `the ${file.split('/').pop()} scan has no upper bound on updated_at`, input: 'a week of rows', consequence: 'rows read grow with time', quote });
        const verdict = { ...EMPTY, prior_points: [
            { point: 'the scan has no upper bound on updated_at', severity: 'blocking', resolved: false, file: 'src/job.ts', line: 1, quote: 'export function job() {' },
            { point: 'bound the window again', severity: 'blocking', resolved: false, file: 'src/job.ts', line: 1, quote: 'export function job() {' },
        ], findings: [scan('src/job.ts', 1, 'export function job() {'), scan('a.ts', 1, 'export const a = 1;'), { ...scan('src/job.ts', 2, 'return 1;'), class: 'correctness' }] } as unknown as Verdict;
        const { open } = account(verdict, undefined, checkoutVerifier(repo));
        expect(open.map(i => [i.kind, i.class, i.locations ?? []])).toEqual([
            // The judge's scan on the human's lines, in like words, is the human's point found again, and so is the same point said as another class on the next line.
            // The same scan in another file is not on the human's lines: its own item.
            ['prior', 'prior point', [{ file: 'src/job.ts', line: 1 }, { file: 'src/job.ts', line: 2 }]], ['prior', 'prior point', []], ['finding', 'production-cost', []],
        ]);
        // On other lines than any human point: the same point in another file, and said as another class on the next line, is one item, every place.
        const apart = account({ ...verdict, prior_points: [] } as Verdict, undefined, checkoutVerifier(repo));
        expect(apart.open.map(i => [i.kind, i.class, i.locations ?? []])).toEqual([['finding', 'production-cost', [{ file: 'a.ts', line: 1 }, { file: 'src/job.ts', line: 2 }]]]);
        // On a human point's lines: a rule break in like words is that point found again; a different rule, or a finding in other
        // words, stays its own item, so fixing the human's point does not leave it for the next round.
        const human = { point: 'null guards on columns the query makes non-null are dead fallbacks', severity: 'blocking', resolved: false, file: 'src/job.ts', line: 2, quote: 'return 1;' };
        const onHuman = account({ ...EMPTY, prior_points: [human],
            findings: [{ class: 'correctness', file: 'src/job.ts', line: 3, issue: 'the retry re-sends the email', input: 'a timeout', consequence: 'two emails', quote: '}' }],
            rules: [
                { id: 'r1', status: 'broken', file: 'src/job.ts', line: 2, quote: 'return 1;', rule: 'No dead fallbacks or null guards on non-null columns.', source: 'AGENTS.md', requirement: true },
                { id: 'r2', status: 'broken', file: 'src/job.ts', line: 3, quote: '}', rule: 'Import the JOBS_TABLE constant; do not inline the raw table name.', source: 'AGENTS.md', requirement: true },
            ] } as unknown as Verdict, undefined, checkoutVerifier(repo));
        expect(onHuman.open.map(i => [i.kind, i.locations ?? []])).toEqual([['prior', [{ file: 'src/job.ts', line: 2 }]], ['rule', []], ['finding', []]]);
        expect(onHuman.open[1].issue).toContain('JOBS_TABLE');
        // A rule break and the finding it caused, on the same lines and in like words, are one item.
        const twice = account({ ...EMPTY, prior_points: [], findings: [{ class: 'correctness', file: 'src/job.ts', line: 2, issue: 'the raw table name is inlined instead of the JOBS_TABLE constant', input: 'any run', consequence: 'a rename misses it', quote: 'return 1;' }],
            rules: [{ id: 'r', status: 'broken', file: 'src/job.ts', line: 2, quote: 'return 1;', rule: 'Import the JOBS_TABLE constant; do not inline the raw table name again.', source: 'AGENTS.md', requirement: true }] } as unknown as Verdict, undefined, checkoutVerifier(repo));
        expect(twice.open.map(i => i.class)).toEqual(['repo-rule']);
        expect(twice.open[0].locations).toEqual([{ file: 'src/job.ts', line: 2 }]);
    });

    it('keeps reads, scans, redundancy and merge impact as notes with stable ids, and answers non-blocking points in the reply', () => {
        const verdict: Verdict = {
            ...EMPTY,
            prior_points: [{ point: 'nit: rename', severity: 'non-blocking', resolved: false }],
            reads: [{ file: 'src/q.ts', line: 10, read: 'select attempts', rules: [{ rule: 'flag off', known_before_read: true, applied_before_read: false }], narrower_source: 'attempt.updated_at', keys: [{ name: 'eventId', inputs: 'answered_at', stable_under_edit: false }], window_bounded: false, keyset: null }],
            scans: [{ file: 'src/s.ts', line: 3, function: 'later', outer: 'attempts', inner: 'answers', fix: 'index by attempt' }],
            redundant: [{ file: 'src/r.ts', line: 5, what: 'null guard', made_redundant_by: 'src/r.ts:2', removed: false }, { file: 'src/r.ts', line: 9, what: 'removed guard', removed: true }],
            merge_impact: [{ symbol: 'parseId', main_file: 'src/id.ts', call_site: 'src/link.ts:4', holds: false, why: 'band dropped' }],
        };
        const { open, notes, answerInReply } = account(verdict, undefined, () => true);
        expect(open).toEqual([]);
        expect(notes.map(i => `${i.class} ${i.file}:${i.line}`)).toEqual([
            'dead-code src/r.ts:5', 'production-cost src/q.ts:10', 'production-cost src/q.ts:10', 'production-cost src/q.ts:10', 'correctness src/q.ts:10', 'production-cost src/s.ts:3', 'correctness src/link.ts:4',
        ]);
        expect(new Set(notes.map(i => i.id)).size).toBe(notes.length);
        expect(account(verdict, undefined, () => true).notes.map(i => i.id)).toEqual(notes.map(i => i.id)); // stable
        expect(answerInReply).toEqual([expect.objectContaining({ point: 'nit: rename' })]);
    });

    it('merges two verdicts: a point is resolved only when every reviewer resolves it', () => {
        const a: Verdict = { ...EMPTY, reviewer: 'claude', prior_points: [{ point: 'Lock before read', severity: 'blocking', resolved: true }], resolved_previous: [{ id: 'x', evidence: 'e' }, { id: 'y', evidence: 'e' }] };
        const b: Verdict = { ...EMPTY, reviewer: 'cursor', prior_points: [{ point: 'lock before read.', severity: 'blocking', resolved: false }], resolved_previous: [{ id: 'x', evidence: 'e' }] };
        const merged = mergeVerdicts([a, b]);
        expect(merged.prior_points).toEqual([expect.objectContaining({ resolved: false, reviewer: 'cursor' })]);
        expect(merged.resolved_previous.map(r => r.id)).toEqual(['x']);
        expect(merged.reviewers?.map(r => r.reviewer)).toEqual(['claude', 'cursor']);
    });

    it('carries a resolved human point into a delta verdict unless the new commits touch its evidence', () => {
        const previous: Verdict = { ...EMPTY, prior_points: [{ point: 'lock before read', resolved: true, evidence: 'src/job.ts:2' }, { point: 'rename it', resolved: true, evidence: 'src/name.ts:9' }] };
        const fresh: Verdict = { ...EMPTY, prior_points: [] };
        expect(carryResolved(fresh, previous, new Set(['src/name.ts'])).prior_points.map(p => p.point)).toEqual(['lock before read']);
        expect(carryResolved({ ...EMPTY, prior_points: [{ point: 'Lock before read', resolved: false }] }, previous, new Set()).prior_points).toHaveLength(2);
    });
});

describe('a second look at what would block', () => {
    const LOCK = { class: 'correctness', severity: 'blocking', file: 'src/job.ts', line: 1, issue: 'returns before the lock is taken', input: 'two runs at once', quote: 'export function job() {', consequence: 'two runs send the same email' };
    const COPY = { ...LOCK, line: 2, issue: 'answers one for every caller', input: 'any caller', quote: 'return 1;', consequence: 'the total is always one' };
    const looking = (extra: Record<string, unknown> = {}) => ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude'], second_look: 'on', ...extra } } });
    const isLook = (prompt: string) => prompt.includes('Try to disprove each one');
    /** The review raises `findings`; the second look answers each by its issue. */
    const run = async (config: ReturnType<typeof looking>, findings: object[], answers: Record<string, object | 'fail'>, options = {}, installed?: string[]) => {
        const seen: Seen = { ...seenNow(), installed };
        const reply = () => {
            const prompt = seen.prompts.at(-1)!;
            if (!isLook(prompt)) return JSON.stringify({ ...EMPTY, findings });
            if (Object.values(answers).includes('fail')) return { exitCode: 1, stdout: '', stderr: 'crashed' };
            const items = JSON.parse(/Items:\n(\[[\s\S]*?\n\])/.exec(prompt)![1]) as Array<{ id: string; issue: string }>;
            return JSON.stringify({ answers: items.map(item => ({ id: item.id, ...(answers[item.issue] as object) })) });
        };
        const result = await runReviewer(repo, 'main', config, fakes(reply, seen, null), () => undefined, { force: true, ...options });
        return { result, looks: seen.prompts.filter(isLook), seen };
    };
    const refuted = { call: 'refute', evidence: 'src/job.ts:1 the lock is the caller\'s', quote: 'export function job() {' };

    it('stops a block only where it quotes the code that disproves it, and shows that finding as disputed', async () => {
        const { result, looks } = await run(looking(), [LOCK, COPY], { [LOCK.issue]: refuted, [COPY.issue]: { call: 'confirm', evidence: 'src/job.ts:2', quote: 'return 1;' } });
        expect(looks).toHaveLength(1); // both findings in one run
        expect(result.outcome).toBe('findings');
        expect(result.items.map(i => i.issue)).toEqual([COPY.issue]);
        expect(result.disputed.map(i => i.issue)).toEqual([LOCK.issue]);
        expect(result.dropped).toEqual([]);
        expect(result.mode).toMatchObject({ ran: 'single', secondLook: { asked: 2, disproved: 1 } });
        expect(result.record?.judges.map(j => j.reviewer)).toEqual(['claude', 'claude second look']);
        expect((await run(looking(), [LOCK], { [LOCK.issue]: refuted })).result.outcome).toBe('passed');
    });

    it('leaves the block when it cannot disprove it: no quote, a quote that is not there, unsure, or a run that failed', async () => {
        for (const answer of [{ ...refuted, quote: undefined }, { ...refuted, quote: 'await lock();' }, { call: 'unsure' }, 'fail'] as const) {
            const { result } = await run(looking({ max_usd_per_day: 1000 }), [LOCK], { [LOCK.issue]: answer });
            expect(result.items.map(i => i.issue), JSON.stringify(answer)).toEqual([LOCK.issue]);
            expect(result.mode?.secondLook, JSON.stringify(answer)).toEqual({ asked: 1, disproved: 0 });
        }
    });

    it('leaves the block and says why when the caps leave no run for it', async () => {
        const { result, looks } = await run(looking({ max_runs_per_day: 1 }), [LOCK], { [LOCK.issue]: refuted });
        expect(looks).toEqual([]);
        expect(result.items.map(i => i.issue)).toEqual([LOCK.issue]);
        expect(result.mode?.secondLook).toEqual({ asked: 0, disproved: 0, notAsked: expect.stringContaining('the daily run cap is reached') });
    });

    it('makes no run when nothing would block, when it is off, and with the orchestrator only for what blocks', async () => {
        expect((await run(looking(), [{ ...LOCK, severity: 'should' }], {})).seen.prompts).toHaveLength(1);
        const off = await run(looking({ second_look: 'off' }), [LOCK], { [LOCK.issue]: refuted });
        expect(off.seen.prompts).toHaveLength(1);
        expect(off.result.items.map(i => i.issue)).toEqual([LOCK.issue]);
        const orchestrated = await run(looking(), [LOCK], { [LOCK.issue]: refuted }, { orchestrator: true });
        expect(orchestrated.result).toMatchObject({ outcome: 'passed', mode: { ran: 'orchestrator', secondLook: { asked: 1, disproved: 1 } } });
    });

    it("asks another vendor's judge when one is listed and installed, and keeps what it said of the first", async () => {
        const two = looking({ reviewers: ['claude', 'cursor'] });
        const { result, seen } = await run(two, [LOCK, COPY], { [LOCK.issue]: refuted, [COPY.issue]: { call: 'confirm', evidence: 'src/job.ts:2', quote: 'return 1;' } });
        expect(seen.ran.map(command => path.basename(command).replace(/\.(cmd|exe)$/, ''))).toEqual(['claude', 'cursor-agent']);
        expect(result.items.map(i => i.issue)).toEqual([COPY.issue]);
        expect(result.mode?.secondLook).toEqual({ asked: 2, disproved: 1, by: 'cursor' });
        expect(result.record?.judges.map(j => j.reviewer)).toEqual(['claude', 'cursor second look']);
        const entries = (await VerdictStore.open(repo, fakes(() => '', seenNow())))!.judgeEntries();
        expect(entries).toEqual([expect.objectContaining({ judge: 'claude', held: 1, disproved: 1 })]);
        // Listed and not installed: the judge that reviewed looks again, and its word on itself is no record.
        // By what answers, not by deleting the fake: a machine with its own cursor-agent has another copy to find.
        const alone = await run(two, [LOCK], { [LOCK.issue]: refuted }, {}, ['claude']);
        expect(alone.result.mode?.secondLook).toEqual({ asked: 1, disproved: 1 });
        expect((await VerdictStore.open(repo, fakes(() => '', seenNow())))!.judgeEntries()).toHaveLength(1);
    });

    it('looks again at a finding two judges raised together, without a panel', async () => {
        const { result, looks } = await run(looking({ reviewers: ['claude', 'cursor'], mode: 'full' }), [LOCK], { [LOCK.issue]: { call: 'confirm', evidence: 'src/job.ts:1', quote: 'export function job() {' } });
        expect(looks).toHaveLength(1);
        expect(result).toMatchObject({ outcome: 'findings', mode: { ran: 'full', secondLook: { asked: 1, disproved: 0 } } });
        expect(result.items.map(i => i.reviewer)).toEqual(['claude+cursor']);
    });

    it("falls back to the judge that reviewed when the other vendor's gives nothing usable", async () => {
        const seen = seenNow();
        const reply = (name: string) => {
            const prompt = seen.prompts.at(-1)!;
            if (!isLook(prompt)) return JSON.stringify({ ...EMPTY, findings: [LOCK] });
            if (name === 'cursor') return { exitCode: 1, stdout: '', stderr: 'not signed in' };
            const [{ id }] = JSON.parse(/Items:\n(\[[\s\S]*?\n\])/.exec(prompt)![1]);
            return JSON.stringify({ answers: [{ id, ...refuted }] });
        };
        const result = await runReviewer(repo, 'main', looking({ reviewers: ['claude', 'cursor'] }), fakes(reply, seen, null), () => undefined, { force: true });
        expect(seen.prompts.filter(isLook)).toHaveLength(2);
        expect(result).toMatchObject({ outcome: 'passed', mode: { secondLook: { asked: 1, disproved: 1 } } });
    });

    it('is kept with the verdict: the same commit asked again gives the same answer without a run', async () => {
        const first = await run(looking(), [LOCK], { [LOCK.issue]: refuted });
        expect(first.result.outcome).toBe('passed');
        const again = await run(looking(), [LOCK], { [LOCK.issue]: refuted }, { force: false });
        expect(again.seen.prompts).toEqual([]);
        expect(again.result).toMatchObject({ outcome: 'passed', cached: true });
        expect(again.result.disputed.map(i => i.issue)).toEqual([LOCK.issue]);
    });
});

describe('what the host adds for the judges', () => {
    const LOCK = { class: 'correctness', severity: 'blocking', file: 'src/job.ts', line: 1, issue: 'returns before the lock', input: 'two runs', quote: 'export function job() {', consequence: 'two emails' };
    const listed = (extra: Record<string, unknown> = {}) => ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude', 'cursor'], max_usd_per_day: 1000, ...extra } } });
    let api: string;
    let facts: string;
    beforeEach(() => {
        api = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'related-api-')));
        fs.writeFileSync(path.join(api, 'client.ts'), 'export const send = () => job();\n');
        execFileSync('git', ['init', '-q', api]);
        execFileSync('git', ['-C', api, 'add', '-A']);
        execFileSync('git', ['-C', api, '-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'one']);
        facts = path.join(bins[0], 'facts.md');
        fs.writeFileSync(facts, 'CI: job.test.ts failed on main\n');
    });
    afterEach(() => { fs.rmSync(api, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
    const review = async (config: ReturnType<typeof listed>, options = {}, findings: object[] = []) => {
        const seen = seenNow();
        const given: string[] = [];
        const reply = () => {
            const prompt = seen.prompts.at(-1)!;
            given.push(fs.readFileSync(/(\S+facts\.md)/.exec(prompt)![1], 'utf8'));
            return JSON.stringify(prompt.includes('The other\nreviewer raised') || prompt.includes('Try to disprove') ? { answers: [] } : { ...EMPTY, findings });
        };
        const result = await runReviewer(repo, 'main', config, fakes(reply, seen, null), () => undefined, { context: { file: facts, related: [api] }, ...options });
        return { result, seen, given };
    };

    it('reaches every judge, in the review, a cross-examination and a second look, and is named on the verdict', async () => {
        const panel = await review(listed({ mode: 'full', panel: 'on' }), { force: true }, [LOCK]);
        const second = await review(listed({ second_look: 'on' }), { force: true }, [LOCK]);
        expect(second.seen.prompts.length).toBeGreaterThan(1);
        for (const { seen, given } of [panel, second]) {
            for (const prompt of seen.prompts) expect(prompt).toContain(`  ${path.basename(api)}: ${api} (at `);
            expect(new Set(given)).toEqual(new Set(['CI: job.test.ts failed on main\n']));
        }
        expect(second.result.mode?.context).toEqual({ facts: { name: 'facts.md', hash: expect.any(String) }, related: [{ name: path.basename(api), commit: expect.any(String) }] });
        expect(JSON.stringify(second.result.mode)).not.toContain('failed on main');
    });

    it('is part of what a verdict answers for: the same facts and commit reuse it, new ones do not', async () => {
        expect((await review(listed())).seen.prompts).toHaveLength(1);
        expect((await review(listed())).seen.prompts).toHaveLength(0);
        fs.writeFileSync(facts, 'CI: green\n');
        expect((await review(listed())).seen.prompts).toHaveLength(1);
        fs.writeFileSync(path.join(api, 'client.ts'), 'export const send = () => null;\n');
        expect((await review(listed())).seen.prompts).toHaveLength(1);
    });

    it('reviews the whole branch again when it changes, and only the new commits when it does not', async () => {
        const push = () => {
            fs.appendFileSync(path.join(repo, 'src/job.ts'), '// more\n');
            git('add', '-A');
            git('commit', '-qm', 'more');
        };
        await review(listed());
        push();
        expect((await review(listed())).result.scope).toBe('delta');
        push();
        fs.writeFileSync(facts, 'CI: another job failed\n');
        expect((await review(listed())).result).toMatchObject({ scope: 'full', why: "prompt, rules, reviewers or the host's context changed" });
    });

    it('reaches the follow-up about what an answer left out', async () => {
        const { seen } = await review(ConfigSchema.parse({ version: 1, review: { coverage: true, reviewer: { enabled: true, reviewers: ['claude'], max_usd_per_day: 1000 } } }), { force: true });
        expect(seen.prompts).toHaveLength(2);
        expect(seen.prompts[1]).toContain(`${path.basename(api)}: ${api} (at `);
    });

    it('never lets code quoted from outside the checkout block', async () => {
        const outside = { ...LOCK, file: path.relative(repo, path.join(api, 'client.ts')), quote: 'export const send = () => job();' };
        const { result } = await review(listed(), { force: true }, [outside]);
        expect(result.items).toEqual([]);
        expect(result.unverified.map(i => i.issue)).toEqual([LOCK.issue]);
    });

    describe('tools on an MCP server', () => {
        const server = (tools: object[]) => `import readline from 'node:readline';
readline.createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params } = JSON.parse(line);
    const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: {} } : method === 'tools/list' ? { tools: ${JSON.stringify(tools)} } : { content: [{ type: 'text', text: '412 errors' }] };
    if (id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
});`;
        const mcp = (allow = ['errors']) => {
            fs.writeFileSync(path.join(api, 'server.mjs'), server([{ name: 'errors', inputSchema: { type: 'object' } }]));
            fs.writeFileSync(path.join(api, 'mcp.json'), JSON.stringify({ mcpServers: { prod: { command: process.execPath, args: [path.join(api, 'server.mjs')], env: { KEY: '${PROD_MCP_KEY}' }, allow } } }));
            return { context: { mcp: path.join(api, 'mcp.json') } };
        };
        beforeEach(() => { vi.stubEnv('PROD_MCP_KEY', 'the-hosts-key'); });
        afterEach(() => { vi.unstubAllEnvs(); });

        it('are given to every judge that takes them, without the key of the server, and a call is on the record', async () => {
            installFake(bins[0], 'codex');
            const seen = { ...seenNow(), installed: ['claude', 'cursor-agent', 'codex'] };
            const answer = fakes(() => JSON.stringify(EMPTY), seen, null);
            // Each judge calls the tool as its CLI does: at the address on its command line, with the key in its environment.
            const calling: Exec = async (command, args, options) => {
                const url = /http:\/\/127\.0\.0\.1:\d+\/mcp/.exec(args.join(' '))?.[0];
                if (url) await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${options.env!.RIGOUR_JUDGE_TOOLS_TOKEN}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'prod__errors', arguments: {} } }) });
                return answer(command, args, options);
            };
            const result = await runReviewer(repo, 'main', listed({ reviewers: ['claude', 'codex', 'cursor'], mode: 'full', judges: 3 }), calling, () => undefined, mcp());
            expect(result.mode?.context?.tools).toEqual({ given: ['prod/errors'], called: { 'prod/errors': 2 } });
            expect(result.mode?.caveats).toEqual(expect.arrayContaining(['allowed, but their server does not say they only read: prod/errors', "cursor cannot be given the host's MCP tools, and judged without them"]));
            for (const prompt of seen.prompts) expect(prompt).toContain('on your MCP server "host": prod/errors');
            for (const unset of seen.unset!) expect(unset).toContain('PROD_MCP_KEY');
            const [claude, codex] = ['claude', 'codex'].map(name => seen.args![seen.ran.findIndex(command => path.basename(command).startsWith(name))]);
            expect(claude.slice(claude.indexOf('--allowedTools'))).toContain('mcp__host');
            expect(JSON.parse(claude[claude.indexOf('--mcp-config') + 1]).mcpServers.host.headers).toEqual({ Authorization: 'Bearer ${RIGOUR_JUDGE_TOOLS_TOKEN}' });
            expect(codex).toEqual(expect.arrayContaining(['mcp_servers.host.bearer_token_env_var="RIGOUR_JUDGE_TOOLS_TOKEN"', 'mcp_servers.host.required=true']));
            expect(JSON.stringify([seen.args, seen.env])).not.toContain('the-hosts-key');
        });

        it('end the review, with no judge asked, when they cannot be served', async () => {
            const seen = seenNow();
            const result = await runReviewer(repo, 'main', listed(), fakes(() => JSON.stringify(EMPTY), seen, null), () => undefined, mcp(['nope']));
            expect(result).toMatchObject({ outcome: 'unavailable', reason: 'the MCP server prod has no tool nope' });
            expect(seen.prompts).toEqual([]);
        });
    });

    it('gives no verdict, and asks no judge, when it cannot be read', async () => {
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', listed(), fakes(() => JSON.stringify(EMPTY), seen, null), () => undefined, { context: { related: [path.join(api, 'nope')] } });
        expect(result).toMatchObject({ outcome: 'unavailable', reason: expect.stringContaining('cannot be read (ENOENT)') });
        expect(seen.prompts).toEqual([]);
    });
});

describe('the order of the judges', () => {
    const listed = (extra: Record<string, unknown> = {}) => ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude', 'cursor'], max_usd_per_day: 1000, ...extra } } });
    const LIMIT = { exitCode: 1, stdout: JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.round(Date.now() / 1000) + 7200, rateLimitType: 'five_hour' } }), stderr: '' };
    const run = async (config: ReturnType<typeof listed>, claudeOut = false, options = {}) => {
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', config, fakes(name => (claudeOut && name === 'claude' ? LIMIT : JSON.stringify(EMPTY)), seen, null), () => undefined, { force: true, ...options });
        return { result, ran: seen.ran.map(command => (path.basename(command).startsWith('claude') ? 'claude' : 'cursor')) };
    };
    const store = async () => (await VerdictStore.open(repo, fakes(() => '', seenNow())))!;

    it('gives the change to the next judge when the plan of the first is used up, without asking the first twice, and says why', async () => {
        const { result, ran } = await run(listed(), true);
        expect(ran).toEqual(['claude', 'cursor']);
        expect(result).toMatchObject({ outcome: 'passed', reviewers: ['cursor'] });
        expect(result.mode?.degraded).toMatch(/^claude gave no verdict, cursor judged instead \(claude: its plan's usage limit is reached until .* UTC\)$/);
    });

    it('by record, starts with a judge that has room until the other has again; as listed, tries the first one still', async () => {
        await run(listed(), true);
        expect((await run(listed())).ran).toEqual(['claude']);
        await run(listed(), true);
        const next = await run(listed({ judge_order: 'record' }));
        expect(next.ran).toEqual(['cursor']);
        expect(next.result.mode?.caveats?.[0]).toMatch(/^cursor reviews first, not the order listed: claude's plan has little or no room until .* UTC \(review.reviewer.judge_order: record\)$/);
        // The only judge there is reviews, whatever its record.
        expect((await run(listed({ judge_order: 'record', reviewers: ['claude'] }))).ran).toEqual(['claude']);
        // That run answered: its plan has room again.
        expect((await run(listed({ judge_order: 'record' }))).ran).toEqual(['claude']);
    });

    it("by record, puts a judge whose findings other vendors' judges disproved behind the others", async () => {
        (await store()).recordJudges([{ at: new Date().toISOString(), judge: 'claude', held: 1, disproved: 9 }]);
        const { result, ran } = await run(listed({ judge_order: 'record' }));
        expect(ran).toEqual(['cursor']);
        expect(result.mode?.caveats?.[0]).toContain("1 of 10 of claude's findings held up when another vendor's judge checked them");
        const both = await run(listed({ judge_order: 'record', mode: 'full' }));
        expect(both.result.reviewers).toEqual(['cursor', 'claude']);
        // The same commit, asked again: the verdict it has, whoever the record would pick now.
        expect((await run(listed({ judge_order: 'record', mode: 'full' }), false, { force: false })).result.cached).toBe(true);
    });
});

describe('a panel of judges', () => {
    const panelConfig = (reviewer: Record<string, unknown>) => ConfigSchema.parse({ version: 1, review: { coverage: false, github_account: 'reviewer-account', reviewer: { enabled: true, reviewers: ['claude', 'cursor', 'codex'], mode: 'full', panel: 'on', ...reviewer } } });
    const LOCK = { class: 'correctness', file: 'src/job.ts', line: 2, issue: 'returns before the lock is taken', quote: 'export function job() {', consequence: 'two runs send the same email' };
    const LONE = { class: 'dead-code', file: 'src/job.ts', line: 1, issue: 'job is exported and never called', quote: 'export function job() {', consequence: 'a reader treats it as the contract' };
    const OPINION = { class: 'duplication', file: 'src/job.ts', line: 2, issue: 'could be one line shorter', quote: 'export function job() {', consequence: '' };

    it("keeps Rigour's own key from every judge, and a key the team names from that judge, in reviews and cross-examinations alike", async () => {
        installFake(bins[0], 'codex');
        const seen = { ...seenNow(), installed: ['claude', 'cursor-agent', 'codex'] };
        const reply = (name: string) => {
            const prompt = seen.prompts.at(-1) ?? '';
            if (prompt.includes('The other\nreviewer raised')) {
                const ids = [...prompt.matchAll(/"id": "([0-9a-f]+)"/g)].map(m => m[1]);
                return JSON.stringify({ answers: ids.map(id => ({ id, call: 'refute', evidence: `src/job.ts:1 ${name}: job is imported by the runner`, quote: LONE.quote })) });
            }
            return JSON.stringify({ ...EMPTY, findings: name === 'codex' ? [LONE] : [] });
        };
        await runReviewer(repo, 'main', panelConfig({ judges: 3, judge_env: { codex: { unset: ['OPENAI_API_KEY'] } } }), fakes(reply, seen), () => undefined);
        const runs = seen.ran.map((command, i) => ({ judge: path.basename(command).replace(/\.(cmd|exe)$/, ''), unset: seen.unset?.[i] ?? [] }));
        expect(runs.length).toBe(5); // three reviews and two cross-examinations
        for (const run of runs) expect(run.unset).toContain('RIGOUR_API_KEY');
        expect(runs.filter(r => r.unset.includes('OPENAI_API_KEY')).map(r => r.judge)).toEqual(['codex']);
    });

    for (const order of [['claude', 'cursor', 'codex'], ['cursor', 'claude', 'codex']]) {
        it(`gives each cross-examination its equal share, fixed before any starts, and records one stopped there as no call (${order.join(', ')})`, async () => {
            // Round 5: the first cross-examination to start took all that was left; the next got $0.01, stopped, and its
            // missing answer read as unsure, which turned a blocking finding into a disputed one by start order alone.
            installFake(bins[0], 'codex');
            const seen = { ...seenNow(), installed: ['claude', 'cursor-agent', 'codex'] };
            const budgets: number[] = [];
            const reply = (name: string) => {
                const prompt = seen.prompts.at(-1) ?? '';
                if (prompt.includes('The other\nreviewer raised')) {
                    const ids = [...prompt.matchAll(/"id": "([0-9a-f]+)"/g)].map(m => m[1]);
                    return JSON.stringify({ answers: ids.map(id => ({ id, call: 'confirm', evidence: `src/job.ts:1 ${name}: job is exported and never called`, quote: LONE.quote })) });
                }
                return JSON.stringify({ ...EMPTY, findings: name === 'codex' ? [LONE] : [] });
            };
            const exec: Exec = async (command, args, options) => {
                const claude = path.basename(command).replace(/\.(cmd|exe)$/, '') === 'claude';
                if (claude && args[0] === '--version') return { exitCode: 0, stdout: '2.1.332 (Claude Code)\n', stderr: '' };
                const out = await fakes(reply, seen)(command, args, options);
                if (!claude || args[0] === '--version') return out;
                const cross = args.some(a => a.includes('The other\nreviewer raised'));
                if (cross) budgets.push(Number(args[args.indexOf('--max-budget-usd') + 1]));
                if (cross) return { exitCode: 1, stdout: JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', result: '', total_cost_usd: 1.1 }), stderr: '' };
                return { ...out, stdout: JSON.stringify({ type: 'result', result: JSON.parse(out.stdout).result ?? out.stdout, total_cost_usd: 0 }) };
            };
            const result = await runReviewer(repo, 'main', panelConfig({ judges: 3, reviewers: order, max_usd_per_review: 3 }), exec, () => undefined);
            expect(budgets).toEqual([1]); // $3 left among three judges, whichever starts first
            const said = JSON.stringify(result);
            expect(said).toContain('no call: claude stopped at its share of the cost cap ($1.10 spent of its $1.00 share)');
        });
    }

    it("prices a cross-examination at the model it ran (review.reviewer.cross_models), not the judge's own", async () => {
        installFake(bins[0], 'codex');
        const seen = { ...seenNow(), installed: ['claude', 'cursor-agent', 'codex'] };
        const reply = (name: string) => {
            const prompt = seen.prompts.at(-1) ?? '';
            if (prompt.includes('The other\nreviewer raised')) {
                const ids = [...prompt.matchAll(/"id": "([0-9a-f]+)"/g)].map(m => m[1]);
                return JSON.stringify({ answers: ids.map(id => ({ id, call: 'refute', evidence: `src/job.ts:1 ${name}: job is imported by the runner`, quote: LONE.quote })) });
            }
            return JSON.stringify({ ...EMPTY, findings: name === 'claude' ? [LONE] : [] });
        };
        // Codex reports tokens only: a million fresh input and 100k output, $4.00 at gpt-5.4, its cross-examination model.
        const withTokens: Exec = async (command, args, options) => {
            const out = await fakes(reply, seen)(command, args, options);
            if (path.basename(command).replace(/\.(cmd|exe)$/, '') !== 'codex' || args[0] === '--version') return out;
            return { ...out, stdout: `${out.stdout}\n${JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1_000_000, cached_input_tokens: 0, output_tokens: 100_000, reasoning_output_tokens: 0 } })}` };
        };
        const result = await runReviewer(repo, 'main', panelConfig({ judges: 3, cross_models: { codex: 'gpt-5.4' }, max_usd_per_review: 100 }), withTokens, () => undefined);
        expect(result.record?.judges.find(j => j.reviewer === 'codex cross-exam')?.cost_usd).toBeCloseTo(4);
    });

    it('confirms what a majority raised, drops what the others refute with evidence, and never blocks on an opinion', async () => {
        installFake(bins[0], 'codex');
        const seen = { ...seenNow(), installed: ['claude', 'cursor-agent', 'codex'] };
        const reply = (name: string) => {
            const prompt = seen.prompts.at(-1) ?? '';
            if (prompt.includes('The other\nreviewer raised')) {
                const ids = [...prompt.matchAll(/"id": "([0-9a-f]+)"/g)].map(m => m[1]);
                return JSON.stringify({ answers: ids.map(id => ({ id, call: 'refute', evidence: `src/job.ts:1 ${name}: job is imported by the runner`, quote: LONE.quote })) });
            }
            if (name === 'codex') return JSON.stringify({ ...EMPTY, findings: [LONE] });
            return JSON.stringify({ ...EMPTY, findings: name === 'claude' ? [LOCK, OPINION] : [{ ...LOCK, line: 3, issue: 'the lock is taken only after it returns' }] });
        };
        const result = await runReviewer(repo, 'main', panelConfig({ judges: 3, cross_models: { claude: 'claude-haiku-4-5' } }), fakes(reply, seen), () => undefined);
        expect(result.reviewers).toEqual(['claude', 'cursor', 'codex']);
        expect(result.mode).toMatchObject({ asked: 'panel', ran: 'panel', source: 'team' });
        expect(result.items.map(i => [i.issue, i.reviewer])).toEqual([[LOCK.issue, 'claude+cursor']]);
        expect(result.dropped.map(i => i.issue)).toEqual([LONE.issue]);
        expect(result.notes.map(i => i.issue)).toEqual([OPINION.issue]);
        expect(seen.prompts).toHaveLength(5); // three blind reviews, then claude and cursor each cross-examine codex's lone finding once
        expect(result.panel?.find(d => d.item.issue === LONE.issue)).toMatchObject({ judges: ['codex'], calls: { codex: 'raised', claude: 'refute', cursor: 'refute' }, status: 'dropped' });
        expect(result.costUsd).toBe(3); // claude's review and claude's cross-examination
        const claudeCalls = (seen.args ?? []).filter((_, i) => path.basename(seen.ran[i]).startsWith('claude'));
        expect(claudeCalls.map(a => a.includes('claude-haiku-4-5'))).toEqual([false, true]); // the cheaper model for the cross-examination only
    });

    it('keeps a finding as disputed when the others refute it without quoting the code, or quote code that is not there', async () => {
        installFake(bins[0], 'codex');
        const seen = { ...seenNow(), installed: ['claude', 'cursor-agent', 'codex'] };
        const quotes: Record<string, string | undefined> = { claude: undefined, cursor: 'import { job } from "./runner";' };
        const reply = (name: string) => {
            const prompt = seen.prompts.at(-1) ?? '';
            if (prompt.includes('The other\nreviewer raised')) {
                const ids = [...prompt.matchAll(/"id": "([0-9a-f]+)"/g)].map(m => m[1]);
                return JSON.stringify({ answers: ids.map(id => ({ id, call: 'refute', evidence: 'src/job.ts:1 the runner imports it', quote: quotes[name] })) });
            }
            return JSON.stringify({ ...EMPTY, findings: name === 'codex' ? [LONE] : [] });
        };
        const result = await runReviewer(repo, 'main', panelConfig({ judges: 3 }), fakes(reply, seen), () => undefined);
        expect(result.panel?.[0]).toMatchObject({ calls: { codex: 'raised', claude: 'unsure', cursor: 'unsure' }, status: 'disputed' });
        expect(result.dropped).toEqual([]);
        expect(result.disputed.map(i => i.issue)).toEqual([LONE.issue]);
    });

    it('runs one judge and says why when only one vendor is installed, and is unavailable when the team requires the panel', async () => {
        const seen = seenNow();
        const reply = () => JSON.stringify({ ...EMPTY, findings: [LOCK] });
        const fallback = await runReviewer(repo, 'main', panelConfig({ reviewers: ['claude', 'codex'] }), fakes(reply, seen), () => undefined);
        expect(fallback.mode).toMatchObject({ asked: 'panel', ran: 'single', degraded: expect.stringContaining('not installed: codex') });
        expect(fallback.items.map(i => i.issue)).toEqual([LOCK.issue]);
        const required = await runReviewer(repo, 'main', panelConfig({ reviewers: ['claude', 'codex'], panel: 'required' }), fakes(reply, seenNow()), () => undefined);
        expect(required.outcome).toBe('unavailable');
        expect(required.reason).toContain('rigour.yml requires two reviewers');
    });

    it('keeps to the daily caps: a review past the run cap is skipped, or unavailable when the team requires the reviewer', async () => {
        const reply = () => JSON.stringify({ ...EMPTY, findings: [LOCK] });
        const skipped = await runReviewer(repo, 'main', panelConfig({ max_runs_per_day: 1 }), fakes(reply, seenNow()), () => undefined);
        expect(skipped.outcome).toBe('skipped');
        expect(skipped.reason).toContain('the daily run cap is reached: 0 of 1 agent runs used today in this repository, and this needs 2 more');
        const required = await runReviewer(repo, 'main', panelConfig({ max_runs_per_day: 1, panel: 'required' }), fakes(reply, seenNow()), () => undefined);
        expect(required.outcome).toBe('unavailable');
    });

    it('counts every run, stops new reviews at the cost cap, and leaves a cross-examination past the run cap disputed', async () => {
        const seen = seenNow();
        const lone = { class: 'dead-code', file: 'src/job.ts', line: 1, issue: 'job is exported and never called', quote: 'export function job() {', consequence: 'a reader treats it as the contract' };
        const reply = (name: string) => JSON.stringify({ ...EMPTY, findings: name === 'claude' ? [LOCK] : [{ ...LOCK, line: 3, issue: 'the lock is taken only after it returns' }, lone] });
        // Two judges fit in a cap of 2; the cross-examination of cursor's lone finding would be a third run.
        const result = await runReviewer(repo, 'main', panelConfig({ max_runs_per_day: 2 }), fakes(reply, seen), () => undefined);
        expect(seen.prompts).toHaveLength(2);
        expect(result.items.map(i => i.issue)).toEqual([LOCK.issue]);
        expect(result.panel?.find(d => d.item.issue === lone.issue)).toMatchObject({ status: 'disputed', note: expect.stringContaining('the daily run cap is reached') });
        // claude reported $1.50: a cost cap of $1 lets no new review start today.
        const capped = await runReviewer(repo, 'main', panelConfig({ max_usd_per_day: 1 }), fakes(reply, seenNow()), () => undefined, { force: true });
        expect(capped).toMatchObject({ outcome: 'skipped', reason: expect.stringContaining('the daily cost cap is reached: $1.50 of $1.00') });
    });

    it('escalates on risk: one judge for a change with no risky function and no human review', async () => {
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', panelConfig({ escalate: 'risk' }), fakes(() => JSON.stringify(EMPTY), seen, null), () => undefined);
        expect(result.mode).toMatchObject({ asked: 'panel', ran: 'single', escalation: expect.stringContaining('no risky changed function') });
        expect(seen.prompts).toHaveLength(1);
        const full = await runReviewer(repo, 'main', panelConfig({ escalate: 'risk' }), fakes(() => JSON.stringify(EMPTY), seenNow(), null), () => undefined, { full: true, force: true });
        expect(full.mode?.ran).toBe('panel'); // the --full hard stop always gets every judge
    });
});

describe('what the team already knows', () => {
    const allowing = ConfigSchema.parse({ version: 1, review: { coverage: false, github_account: 'reviewer-account', reviewer: { enabled: true, reviewers: ['claude', 'cursor'], dismissals: true } } });

    it('refuses a dismissal unless the team allows them: fix the code, or the reviewer', async () => {
        const first = await runReviewer(repo, 'main', allowing, fakes(() => JSON.stringify({ ...EMPTY, findings: [{ class: 'correctness', file: 'src/job.ts', line: 2, issue: 'returns before the lock is taken', quote: 'export function job() {', consequence: 'two runs send the same email' }] }), seenNow()), () => undefined);
        expect((await dismissReviewerFinding(repo, first.items[0].id, 'the runner holds a lock', false)).error).toContain('this team does not dismiss reviewer findings');
        expect(fs.existsSync(path.join(repo, '.rigour/dismissed-review-items.json'))).toBe(false);
    });

    it('a dismissed finding reaches the next judge as settled, and a re-worded repeat never blocks', async () => {
        fs.mkdirSync(path.join(repo, 'docs'));
        fs.writeFileSync(path.join(repo, 'docs/jobs.md'), 'The job runner (src/job.ts) takes the lock first.\n');
        git('add', '-A');
        git('commit', '-qm', 'docs');
        const finding = { class: 'correctness', file: 'src/job.ts', line: 2, issue: 'returns before the lock is taken', quote: 'export function job() {', consequence: 'two runs send the same email' };
        const first = await runReviewer(repo, 'main', allowing, fakes(() => JSON.stringify({ ...EMPTY, findings: [finding] }), seenNow()), () => undefined);
        expect(first.outcome).toBe('findings');
        expect(await dismissReviewerFinding(repo, 'abcdef0123', 'not one of ours', true)).toEqual({ error: 'no open reviewer finding abcdef0123 on feature: run `rigour review --reviewer` and copy the id it shows' });
        expect((await dismissReviewerFinding(repo, first.items[0].id, 'the runner holds a lock one level up', true)).item?.issue).toBe('returns before the lock is taken');
        expect((await reviewStatus(repo, 'feature'))?.last?.open).toEqual([]); // not work any more, right away

        const seen = seenNow();
        // The same commit again: no new run; the stored decision is reused, with the dismissal applied.
        const reused = await runReviewer(repo, 'main', allowing, fakes(() => JSON.stringify(EMPTY), seenNow()), () => undefined);
        expect(reused).toMatchObject({ cached: true, outcome: 'passed' });
        expect(reused.dismissed.map(i => i.issue)).toEqual(['returns before the lock is taken']);
        // A fresh review: the judge is told it is settled, and a re-worded repeat does not block either.
        const again = await runReviewer(repo, 'main', allowing, fakes(() => JSON.stringify({ ...EMPTY, findings: [{ ...finding, issue: 'returns before the lock is taken, so it races' }] }), seen), () => undefined, { force: true });
        expect(again.cached).toBe(false);
        expect(again.outcome).toBe('passed');
        expect(again.dismissed.map(i => i.issue)).toEqual(['returns before the lock is taken, so it races']);
        expect(seen.files['team-knowledge.md']).toContain('dismissed as not a bug by t@example.com: src/job.ts:2 [correctness] returns before the lock is taken (reason: the runner holds a lock one level up)');
        expect(seen.files['team-knowledge.md']).toContain('docs/jobs.md (names src/job.ts');
        const told = seenNow();
        await runReviewer(repo, 'main', allowing, fakes(() => JSON.stringify(EMPTY), told), () => undefined, { force: true, checks: ['src/job.ts:1 Unused export `job`'] });
        expect(told.files['team-knowledge.md']).toContain("## Already found by Rigour's checks on this change: do not report them again\n- src/job.ts:1 Unused export `job`");
    });

    it('leaves a lesson out only where its compiled check ran on the change, and then says it is covered', async () => {
        fs.mkdirSync(path.join(repo, '.rigour'), { recursive: true });
        fs.writeFileSync(path.join(repo, '.rigour', 'review-lessons.json'), JSON.stringify({ version: 1, lessons: [{
            id: 'aa11bb22cc33', text: 'job must take the lock before its first read', file: 'src/job.ts', symbols: ['job'], state: 'verified', createdAt: '', updatedAt: '',
            evidence: [{ kind: 'point', pr: 1, comment: 'p', author: 'r' }, { kind: 'accepted', pr: 1, comment: 'a', author: 'lead@team' }],
        }] }));
        const covered = [{ checkId: 'c-aa11bb22cc33', lessonId: 'aa11bb22cc33', message: 'job must take the lock before its first read' }];
        const ran = seenNow();
        await runReviewer(repo, 'main', allowing, fakes(() => JSON.stringify(EMPTY), ran), () => undefined, { force: true, covered, checks: ['src/job.ts:1 `job`: the team\'s lesson says not to'] });
        expect(ran.files['team-knowledge.md']).toContain('- covered by compiled check c-aa11bb22cc33 for lesson aa11bb22cc33: job must take the lock before its first read');
        expect(ran.files['team-knowledge.md']).toContain("- src/job.ts:1 `job`: the team's lesson says not to");
        expect(ran.files['team-knowledge.md']).not.toMatch(/Lessons this team taught[^#]*take the lock/);
        // The check did not run on this path: the lesson stays with the judge.
        const notRan = seenNow();
        await runReviewer(repo, 'main', allowing, fakes(() => JSON.stringify(EMPTY), notRan), () => undefined, { force: true });
        expect(notRan.files['team-knowledge.md']).toMatch(/Lessons this team taught[^#]*take the lock/);
        expect(notRan.files['team-knowledge.md']).not.toContain('covered by compiled check');
    });

    it('fails closed: a finding whose judge left out the consequence still blocks', async () => {
        const result = await runReviewer(repo, 'main', config, fakes(() => JSON.stringify({ ...EMPTY, findings: [{ class: 'correctness', file: 'src/job.ts', line: 2, issue: 'returns before the lock', quote: 'export function job() {' }] }), seenNow()), () => undefined);
        expect(result.items.map(i => i.issue)).toEqual(['returns before the lock']);
        expect(result.notes).toEqual([]);
    });
});


describe("a human's prior point", () => {
    const point = (over: Partial<PriorPoint>): PriorPoint => ({ point: 'keep a separate case for a visitor with no account', review: 'senior 2026-09-25T18:09:11Z', severity: 'blocking', resolved: false, evidence: 'tests/e2e/gate.ts:137', file: 'tests/e2e/gate.ts', line: 137, quote: 'expect(href).toMatch(/account_id=/)', ...over });
    const verdict = (p: PriorPoint): Verdict => ({ ...EMPTY, prior_points: [p] } as unknown as Verdict);
    const approvals = [{ login: 'senior', at: '2026-09-28T15:12:53Z' }];

    it('blocks where the judge quotes the code that keeps it open and no one approved since', () => {
        const { open } = account(verdict(point({})), undefined, () => true, { approvals: [], inCheckout: () => undefined });
        expect(open.map(i => i.issue)).toEqual(['keep a separate case for a visitor with no account']);
    });

    it('is settled by its own reviewer approving after raising it: a note, never a block', () => {
        const { open, notes } = account(verdict(point({})), undefined, () => true, { approvals, inCheckout: () => undefined });
        expect(open).toEqual([]);
        expect(notes).toMatchObject([{ kind: 'prior', issue: 'keep a separate case for a visitor with no account', evidence: 'senior approved on 2026-09-28T15:12:53Z, after raising it: settled' }]);
    });

    it('is not settled by an approval before it, by another person, or when the judge names no reviewer', () => {
        const before = account(verdict(point({})), undefined, () => true, { approvals: [{ login: 'senior', at: '2026-09-20T00:00:00Z' }], inCheckout: () => undefined });
        const other = account(verdict(point({})), undefined, () => true, { approvals: [{ login: 'peer', at: '2026-09-28T15:12:53Z' }], inCheckout: () => undefined });
        const unnamed = account(verdict(point({ review: undefined })), undefined, () => true, { approvals, inCheckout: () => undefined });
        for (const result of [before, other, unnamed]) expect(result.open).toHaveLength(1);
        const undated = account(verdict(point({ review: 'senior' })), undefined, () => true, { approvals, inCheckout: () => undefined });
        expect(undated.open).toEqual([]); // the reviewer named and approved: settled
    });

    it('that calls something missing is unverified when the checkout has it elsewhere', () => {
        const searched: string[] = [];
        const found = account(verdict(point({ absent: 'origin=native&returnTo=' })), undefined, () => true, { approvals: [], inCheckout: text => (searched.push(text), 'src/lib/Upsell.test.ts:128') });
        expect(searched).toEqual(['origin=native&returnTo=']);
        expect(found.open).toEqual([]);
        expect(found.unverified).toMatchObject([{ kind: 'prior', evidence: 'says "origin=native&returnTo=" is missing, and the checkout has it at src/lib/Upsell.test.ts:128' }]);
        const missing = account(verdict(point({ absent: 'origin=native&returnTo=' })), undefined, () => true, { approvals: [], inCheckout: () => undefined });
        expect(missing.open).toHaveLength(1); // searched, not there: the point stands on its quote
    });
});

describe('searching the checkout for what a point calls missing', () => {
    it('finds the first line of the text anywhere in the tracked tree, and nothing untracked', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-search-'));
        try {
            execFileSync('git', ['-C', dir, 'init', '-q']);
            fs.mkdirSync(path.join(dir, 'src'));
            fs.writeFileSync(path.join(dir, 'src', 'a.test.ts'), 'it("no account", () => {\n  expect(href).toBe("/checkout?origin=native");\n});\n');
            fs.writeFileSync(path.join(dir, 'untracked.ts'), 'const ghost = 1;\n');
            execFileSync('git', ['-C', dir, 'add', 'src']);
            const search = checkoutSearch(dir);
            expect(search('  expect(href).toBe("/checkout?origin=native");\n  more')).toBe('src/a.test.ts:2');
            expect(search('const ghost = 1;')).toBeUndefined();
            expect(search('   \n')).toBeUndefined();
        } finally {
            fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    });
});

describe('a block sits on a line the change touched', () => {
    const diff = [
        'diff --git a/src/player.ts b/src/player.ts', '--- a/src/player.ts', '+++ b/src/player.ts',
        '@@ -10,4 +10,5 @@ function resume() {', '   const a = 1;', '-  old();', '+  report(a);', '+  report(b);', '   return a;', '   }',
        'diff --git a/src/gone.ts b/src/gone.ts', '--- a/src/gone.ts', '+++ /dev/null', '@@ -1,2 +0,0 @@', '-export const x = 1;', '-export const y = 2;',
        'diff --git a/src/new.ts b/src/new.ts', '--- /dev/null', '+++ b/src/new.ts', '@@ -0,0 +1,2 @@', '+export const z = 1;', '+export const w = 2;', '',
    ].join('\n');
    const changed = changedLinesOf(diff);
    const rule = (file: string, line: number | undefined): Verdict => ({ ...EMPTY, prior_points: [], rules: [{ id: 'r1', status: 'broken', rule: 'wrap every navigation target in resolve()', source: 'AGENTS.md', requirement: true, file, line, quote: 'preloadCode(target)' }] } as unknown as Verdict);
    const checks = { approvals: [], inCheckout: () => undefined, changed };

    it('reads the touched lines of a diff: added lines, the place of a deletion, nothing for a deleted file', () => {
        expect([...changed.get('src/player.ts')!].sort((a, b) => a - b)).toEqual([11, 12]); // the deletion's place, then the two added lines (11 is both)
        expect([...changed.get('src/new.ts')!]).toEqual([1, 2]);
        expect(changed.has('src/gone.ts')).toBe(false);
    });

    it('blocks a verified rule break near a touched line, and notes one on lines the change did not touch, or with no line', () => {
        expect(account(rule('src/player.ts', 14), undefined, () => true, checks).open).toHaveLength(1); // within the window of line 12
        const far = account(rule('src/player.ts', 1819), undefined, () => true, checks);
        expect(far.open).toEqual([]);
        expect(far.notes).toMatchObject([{ kind: 'rule', line: 1819, evidence: expect.stringContaining('on a line this change did not touch: what the code already had, never a block on this change') }]);
        const unplaced = account(rule('src/player.ts', undefined), undefined, () => true, checks);
        expect(unplaced.open).toEqual([]);
        expect(unplaced.notes[0].evidence).toContain('names no line');
        expect(account(rule('src/other.ts', 3), undefined, () => true, checks).open).toEqual([]); // a file the change did not touch at all
    });

    it("leaves a human's point, and every item when the diff is unknown, as before", () => {
        const point: Verdict = { ...EMPTY, prior_points: [{ point: 'wrap the target', review: 'senior 2026-10-01', severity: 'blocking', resolved: false, file: 'src/player.ts', line: 1819, quote: 'preloadCode(target)' }] } as unknown as Verdict;
        expect(account(point, undefined, () => true, checks).open).toHaveLength(1);
        expect(account(rule('src/player.ts', 1819), undefined, () => true, { approvals: [], inCheckout: () => undefined }).open).toHaveLength(1);
    });
});

describe("a human's should-fix point", () => {
    it('is shown with its quote and never blocks, like a should-fix finding', () => {
        const verdict = { ...EMPTY, prior_points: [{ point: 'a reopened deck reads as a return every day', review: 'senior 2026-10-01', severity: 'should-fix', resolved: false, file: 'src/job.ts', line: 2, quote: 'return 1;' }] } as unknown as Verdict;
        const { open, advisory, unverified } = account(verdict, undefined, checkoutVerifier(repo));
        expect(open).toEqual([]);
        expect(advisory.map(i => [i.kind, i.issue])).toEqual([['prior', 'a reopened deck reads as a return every day']]);
        expect(unverified).toEqual([]);
        const unplaced = account({ ...verdict, prior_points: [{ ...verdict.prior_points[0], quote: 'not in the file' }] } as Verdict, undefined, checkoutVerifier(repo));
        expect(unplaced.advisory).toEqual([]); // a should-fix the judge cannot show is not worth a person's time
        expect(unplaced.unverified).toHaveLength(1);
    });
});

describe("the reviewer's own severity label", () => {
    const at = '2026-10-01T10:00:00Z';
    const labels: LabelledPoint[] = [
        { login: 'senior', at, severity: 'blocking', text: 'The kill switch is read after every query: check it first.' },
        { login: 'senior', at, severity: 'should-fix', text: 'The comment on the window still says daily.' },
    ];
    const point = (over: Partial<PriorPoint>): Verdict => ({ ...EMPTY, prior_points: [{ point: 'the kill switch is read after every query', review: 'senior 2026-10-01T10:00:00Z', severity: 'should-fix', resolved: false, file: 'src/job.ts', line: 2, quote: 'return 1;', ...over }] } as unknown as Verdict);

    it('wins over the judge: a blocker the judge read as a should-fix blocks, and the disagreement is said', () => {
        const { open, advisory } = account(point({}), undefined, checkoutVerifier(repo), { approvals: [], inCheckout: () => undefined, labels });
        expect(advisory).toEqual([]);
        expect(open).toMatchObject([{ kind: 'prior', evidence: 'the review labels it blocking; the judge read should-fix' }]);
    });

    it('matches the review by its date however the judge writes the time, and falls back to the reviewer\'s latest labelled review', () => {
        const later: LabelledPoint = { login: 'senior', at: '2026-10-03T09:00:00Z', severity: 'should-fix', text: 'The kill switch is read after every query: check it first.' };
        for (const review of ['senior 2026-10-01', 'senior 2026-10-01 10:00', 'senior']) {
            const { open, labels: counted } = account(point({ review }), undefined, checkoutVerifier(repo), { approvals: [], inCheckout: () => undefined, labels });
            expect(open).toHaveLength(1);
            expect(counted).toEqual({ served: 2, taken: 1, disagreed: 1 });
        }
        // No review of that reviewer on the judge's date: the reviewer's latest labelled review decides (here, a should-fix).
        const { open, advisory } = account(point({ review: 'senior 2026-09-30', severity: 'blocking' }), undefined, checkoutVerifier(repo), { approvals: [], inCheckout: () => undefined, labels: [...labels, later] });
        expect([open.length, advisory.length]).toEqual([0, 1]);
    });

    it('applies only to the same reviewer, and only to a point that reads like the labelled line; the counts say so', () => {
        for (const over of [{ review: 'peer 2026-10-01T10:00:00Z' }, { point: 'the email retry sends twice' }]) {
            const { open, advisory, labels: counted } = account(point(over), undefined, checkoutVerifier(repo), { approvals: [], inCheckout: () => undefined, labels });
            expect([open.length, advisory.length]).toEqual([0, 1]); // the judge's should-fix stands
            expect(counted).toEqual({ served: 2, taken: 0, disagreed: 0 });
        }
    });
});

describe('the judge Rigour launches', () => {
    it('runs claude with every memory file switched off and no shell, and never a claude older than its isolation was verified in', async () => {
        const reviewer = ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude'] } } });
        const old = seenNow();
        // The installed fake is claude on Unix and claude.cmd on Windows: name both.
        old.versions = { [path.join(bins[0], 'claude')]: '2.1.284 (Claude Code)', [path.join(bins[0], 'claude.cmd')]: '2.1.284 (Claude Code)' };
        const refused = await runReviewer(repo, 'main', reviewer, fakes(() => JSON.stringify(EMPTY), old, null), () => undefined, { trigger: 'review' });
        expect(old.ran.filter(command => path.basename(command).startsWith('claude'))).toEqual([]); // below it, the repository's settings might load
        expect(refused.mode?.skipped).toContain("claude 2.1.284 (Claude Code) skipped: its isolation from the reviewed repository's own settings is verified on Claude Code 2.1.285 or later; update Claude Code");
        const current = seenNow();
        const verified = await runReviewer(repo, 'main', reviewer, fakes(() => JSON.stringify(EMPTY), current, null), () => undefined, { trigger: 'review', force: true });
        expect(verified.outcome).toBe('passed');
        const claude = current.ran.findIndex(command => path.basename(command).startsWith('claude'));
        expect(current.env?.[claude]).toEqual({ CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
        expect(verified.record?.judges.map(j => j.outside_repo)).toEqual([undefined]);
        const args = current.args?.[claude] ?? [];
        expect(args.slice(args.indexOf('--tools') + 1, args.indexOf('--allowedTools'))).toEqual(['Read', 'Grep', 'Glob']);
        expect(args.slice(args.indexOf('--disallowedTools') + 1)).toContain('Bash');
    });

    it('never runs cursor on an independent or CI review, where it would trust a workspace someone else wrote', async () => {
        const seen = { ...seenNow(), installed: ['cursor-agent'] };
        const cursorOnly = ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['cursor'] } } });
        const result = await runReviewer(repo, 'main', cursorOnly, fakes(() => JSON.stringify(EMPTY), seen, null), () => undefined, { trigger: 'review', independent: true });
        expect(seen.ran).toEqual([]);
        expect(result.mode?.skipped?.join('\n')).toContain("cursor skipped: it trusts the workspace it reviews (--trust)");
    });
});

describe("the review on the task's thread", () => {
    it('appends each review of a branch to its task, and never a backtest replaying history', async () => {
        const seen = seenNow();
        await runReviewer(repo, 'main', ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude'] } } }), fakes(() => JSON.stringify(EMPTY), seen, null), () => undefined, { trigger: 'review', checks: ['src/a.ts:1 an unused export'] });
        const thread = readThread(repo, 'feature');
        expect(thread?.events.map(e => [e.kind, e.trigger, e.outcome, e.blocking, e.checks])).toEqual([['review', 'review', 'passed', 0, 1]]);
        expect(thread?.events[0].integrity).toEqual(expect.any(String));
        expect(thread?.events[0]).toMatchObject({ cost_usd: 1.5, cost_basis: 'runs' }); // every run this review made: the same dollars as its cost row
        const cached = await runReviewer(repo, 'main', ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude'] } } }), fakes(() => JSON.stringify(EMPTY), seenNow(), null), () => undefined, { trigger: 'review' });
        expect(cached.cached).toBe(true);
        expect(cached.spentUsd).toBeUndefined(); // --json reports spent_usd 0
        expect(readThread(repo, 'feature')?.events[1]).not.toHaveProperty('cost_usd'); // a cached verdict spent nothing
        expect(readThread(repo, 'feature')?.events).toHaveLength(2);
        await runReviewer(repo, 'main', config, fakes(() => JSON.stringify({ ...EMPTY, prior_points: [] }), seenNow()), () => undefined, { pr: 42, reviewsBefore: '2026-10-03', force: true });
        expect(readThread(repo, 'feature')?.events).toHaveLength(2);
    });
});

describe('a claude judge refused for a stale ANTHROPIC_API_KEY', () => {
    const saved = process.env.ANTHROPIC_API_KEY;
    afterEach(() => { if (saved === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = saved; });
    const refused = () => ({ exitCode: 1, stdout: `${JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Invalid API key · Fix external API key', total_cost_usd: 0 })}\n`, stderr: '' });
    const claudeOnly = (reviewer: Record<string, unknown> = {}) => ConfigSchema.parse({ version: 1, review: { coverage: false, github_account: 'reviewer-account', reviewer: { enabled: true, reviewers: ['claude'], ...reviewer } } });

    it('is unavailable with the hint, and keeps passing the key by default', async () => {
        process.env.ANTHROPIC_API_KEY = 'sk-ant-synthetic-stale';
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', claudeOnly(), fakes(refused, seen), () => undefined);
        expect(result.outcome).toBe('unavailable');
        expect(result.reason).toContain('Invalid API key');
        expect(result.reason).toContain("an ANTHROPIC_API_KEY in this environment overrides the claude CLI's own login");
        expect(seen.unset?.every(list => !list?.includes('ANTHROPIC_API_KEY'))).toBe(true);
    });

    it('keeps the hint when another judge replaces claude, whether it answers or not', async () => {
        process.env.ANTHROPIC_API_KEY = 'sk-ant-synthetic-stale';
        installFake(bins[0], 'codex');
        const both = (reviewer: Record<string, unknown> = {}) => claudeOnly({ reviewers: ['claude', 'codex'], ...reviewer });
        const answered = await runReviewer(repo, 'main', both(), fakes(name => (name === 'claude' ? refused() : JSON.stringify(EMPTY)), { ...seenNow(), installed: ['claude', 'codex'] }), () => undefined);
        expect(answered.outcome).toBe('passed');
        expect(answered.mode?.degraded).toContain("claude gave no verdict, codex judged instead (claude: an ANTHROPIC_API_KEY in this environment overrides the claude CLI's own login");
        const failed = await runReviewer(repo, 'main', both(), fakes(name => (name === 'claude' ? refused() : { exitCode: 1, stdout: '', stderr: 'codex: offline' }), { ...seenNow(), installed: ['claude', 'codex'] }), () => undefined, { force: true });
        expect(failed.outcome).toBe('unavailable');
        expect(failed.reason).toContain('codex: no answer');
        expect(failed.reason).toContain("claude: an ANTHROPIC_API_KEY in this environment overrides the claude CLI's own login");
    });

    it('gives no hint once the team unsets the key for the judge', async () => {
        process.env.ANTHROPIC_API_KEY = 'sk-ant-synthetic-stale';
        const result = await runReviewer(repo, 'main', claudeOnly({ judge_env: { claude: { unset: ['ANTHROPIC_API_KEY'] } } }), fakes(refused, seenNow()), () => undefined);
        expect(result.outcome).toBe('unavailable');
        expect(result.reason).not.toContain('overrides the claude CLI');
    });
});

describe('judges under a profile', () => {
    const saved = { RIGOUR_PROFILE: process.env.RIGOUR_PROFILE, RIGOUR_PROFILES: process.env.RIGOUR_PROFILES, CODEX_HOME: process.env.CODEX_HOME };
    let state: string;
    let shared: string;
    const configWith = (reviewer: Record<string, unknown>) => ConfigSchema.parse({ version: 1, review: { coverage: false, github_account: 'reviewer-account', reviewer: { enabled: true, ...reviewer } } });
    const clean = () => JSON.stringify(EMPTY);
    /** A profile applied to this process, and a shared Codex home holding a synthetic config.toml. */
    const underProfile = (profile: Record<string, unknown>) => {
        fs.writeFileSync(process.env.RIGOUR_PROFILES!, JSON.stringify({ profiles: [{ name: 'synthetic-co', match: [repo], ...profile }] }));
        process.env.RIGOUR_PROFILE = 'synthetic-co';
    };
    beforeEach(() => {
        state = fs.mkdtempSync(path.join(os.tmpdir(), 'reviewer-profile-'));
        shared = path.join(state, 'shared-codex');
        fs.mkdirSync(shared);
        fs.writeFileSync(path.join(shared, 'config.toml'), '[mcp_servers.synthetic]\ncommand = "echo"\n');
        process.env.CODEX_HOME = shared;
        process.env.RIGOUR_PROFILES = path.join(state, 'profiles.json');
        installFake(bins[0], 'codex');
    });
    afterEach(() => {
        for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
        fs.rmSync(state, { recursive: true, force: true });
    });

    it("never runs codex on a Codex home every organization shares: unavailable, with the directory and the fix", async () => {
        underProfile({});
        const seen = { ...seenNow(), installed: ['codex'] };
        const result = await runReviewer(repo, 'main', configWith({ reviewers: ['codex'] }), fakes(clean, seen), () => undefined);
        expect(result.outcome).toBe('unavailable');
        expect(reviewerBlocks(result)).toBe(true);
        expect(result.reason).toContain(`codex skipped under profile synthetic-co: codex would read ${shared} (config.toml)`);
        expect(result.reason).toContain('--codex-home <dir>');
        expect(seen.ran).toEqual([]);
    });

    it("runs codex in the profile's own Codex home", async () => {
        const own = path.join(state, 'synthetic-co-codex');
        underProfile({ codexHome: own });
        const seen = { ...seenNow(), installed: ['codex'] };
        const result = await runReviewer(repo, 'main', configWith({ reviewers: ['codex'] }), fakes(clean, seen), () => undefined);
        expect(result.outcome).toBe('passed');
        expect(seen.env).toEqual([{ CODEX_HOME: own }]);
        expect(result.mode?.skipped).toBeUndefined();
    });

    it('runs the next judge when one is skipped, and says so; a required panel without it is unavailable', async () => {
        underProfile({});
        const seen = { ...seenNow(), installed: ['claude', 'cursor-agent', 'codex'] };
        const single = await runReviewer(repo, 'main', configWith({ reviewers: ['cursor', 'codex', 'claude'] }), fakes(clean, seen), () => undefined);
        expect(single.outcome).toBe('passed');
        expect(single.reviewers).toEqual(['claude']);
        expect(single.mode?.skipped).toEqual([expect.stringMatching(/^cursor skipped under profile synthetic-co: .*--cursor-shared/), expect.stringMatching(/^codex skipped under profile synthetic-co: /)]);
        const required = await runReviewer(repo, 'main', configWith({ reviewers: ['claude', 'codex'], mode: 'full', panel: 'required' }), fakes(clean, { ...seenNow(), installed: ['claude', 'codex'] }), () => undefined);
        expect(required.outcome).toBe('unavailable');
        expect(required.reason).toContain('codex skipped under profile synthetic-co: ');
    });

    it('names each judge that did not run with its own reason, never "not installed" or "under this profile" for another', async () => {
        // A codex refused for its config and a cursor refused on an independent review were summed up as "not installed".
        installFake(bins[0], 'codex');
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
        fs.writeFileSync(path.join(home, 'config.toml'), 'model_provider = "acme"\n[model_providers.acme]\nbase_url = "https://llm.example.test/v1"\nexperimental_bearer_token = "abc"\n');
        const saved = process.env.CODEX_HOME;
        process.env.CODEX_HOME = home;
        try {
            const result = await runReviewer(repo, 'main', configWith({ reviewers: ['claude', 'cursor', 'codex'], mode: 'full', judges: 3 }), fakes(clean, { ...seenNow(), installed: ['claude', 'cursor-agent', 'codex'] }), () => undefined, { independent: true });
            const degraded = result.mode?.degraded ?? '';
            expect(degraded).toContain('cursor skipped: it trusts the workspace it reviews');
            expect(degraded).toContain("codex judge refused: codex's provider config carries credentials");
            expect(degraded).not.toMatch(/not installed|under this profile/);
        } finally {
            if (saved === undefined) delete process.env.CODEX_HOME;
            else process.env.CODEX_HOME = saved;
            fs.rmSync(home, { recursive: true, force: true });
        }
    });

    it('runs cursor under a profile that allows it, and codex as before without a profile', async () => {
        underProfile({ cursorShared: true });
        const seen = { ...seenNow(), installed: ['cursor-agent'] };
        expect((await runReviewer(repo, 'main', configWith({ reviewers: ['cursor'] }), fakes(clean, seen), () => undefined)).reviewers).toEqual(['cursor']);
        delete process.env.RIGOUR_PROFILE;
        const plain = { ...seenNow(), installed: ['codex'] };
        const result = await runReviewer(repo, 'main', configWith({ reviewers: ['codex'] }), fakes(clean, plain), () => undefined);
        expect(result.reviewers).toEqual(['codex']);
        // Its config.toml is not read at all now (--ignore-user-config: a trusted repository's own config would load with it).
        expect(result.record?.judges[0]).toMatchObject({ reviewer: 'codex' });
        expect(result.record?.judges[0].outside_repo).toBeUndefined();
    });
});

describe('a judge that answers nothing', () => {
    const saved = { CLAUDECODE: process.env.CLAUDECODE, CLAUDE_CODE_ENTRYPOINT: process.env.CLAUDE_CODE_ENTRYPOINT };
    afterEach(() => { for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
    const empty = () => ({ exitCode: 0, stdout: `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', duration_api_ms: 0, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 } })}\n`, stderr: '' });
    const claudeOnly = ConfigSchema.parse({ version: 1, review: { coverage: false, github_account: 'reviewer-account', reviewer: { enabled: true, reviewers: ['claude'] } } });

    it('is unavailable, says to check its login, and that it started inside another agent session; the judge never sees CLAUDE_CODE_ENTRYPOINT', async () => {
        process.env.CLAUDECODE = '1';
        process.env.CLAUDE_CODE_ENTRYPOINT = 'claude-desktop';
        const seen = seenNow();
        const result = await runReviewer(repo, 'main', claudeOnly, fakes(empty, seen), () => undefined);
        expect(result.outcome).toBe('unavailable');
        expect(reviewerBlocks(result)).toBe(true);
        expect(result.reason).toBe('claude: the claude CLI answered nothing (0 output tokens); check its login: `claude auth status`; started inside another agent session');
        expect(seen.unset?.every(list => list?.includes('CLAUDE_CODE_ENTRYPOINT') && !list.includes('CLAUDECODE'))).toBe(true);
    });

    it('does not mention another session when none is around', async () => {
        delete process.env.CLAUDECODE;
        delete process.env.CLAUDE_CODE_ENTRYPOINT;
        const result = await runReviewer(repo, 'main', claudeOnly, fakes(empty, seenNow()), () => undefined);
        expect(result.reason).toBe('claude: the claude CLI answered nothing (0 output tokens); check its login: `claude auth status`');
    });
});
