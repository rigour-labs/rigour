import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readCompiledChecks, readLessons } from '@rigour-labs/core';
import { learnReviewsCommand } from './learn-reviews.js';
import { commentBody } from './review-post.js';

// A person at their terminal types what it asks for; that an agent cannot is only-a-person.test.ts's to show.
vi.mock('./rules-person.js', async original => ({ ...await original<typeof import('./rules-person.js')>(), decidedByAPerson: async () => undefined }));

let repo: string;
beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-reviews-cli-'));
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
    execFileSync('git', ['-C', repo, 'config', 'user.email', 'ana@example.com']);
    fs.mkdirSync(path.join(repo, '.rigour'));
    fs.writeFileSync(path.join(repo, '.rigour', 'review-lessons.json'), JSON.stringify({ version: 1, lessons: [{
        id: 'L1', text: 'Never call `fetchAll` in a request handler.', file: 'src/load.ts', symbols: ['fetchAll'], state: 'verified', createdAt: '', updatedAt: '',
        evidence: [{ kind: 'point', pr: 1, comment: 'p', author: 'r' }, { kind: 'accepted', pr: 1, comment: 'a', author: 'ana@example.com' }],
    }] }));
});
afterEach(() => { fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); vi.restoreAllMocks(); });

describe('rigour learn-reviews --compile', () => {
    it('proposes a check, runs it only once a person approves it, and records who took it back', async () => {
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await learnReviewsCommand(repo, { compile: true });
        expect(out.mock.calls.flat().join('\n')).toContain('proposed');
        expect(out.mock.calls.flat().join('\n')).toContain('--approve-check <id>');
        await learnReviewsCommand(repo, { approveCheck: 'c-L1' });
        expect(readCompiledChecks(repo)[0]).toMatchObject({ state: 'active', by: 'ana@example.com' });
        await learnReviewsCommand(repo, { withdrawCheck: 'c-L1' });
        expect(readCompiledChecks(repo)[0]).toMatchObject({ state: 'withdrawn' });
    });

    it('refuses a decision when no git email names who made it', async () => {
        execFileSync('git', ['-C', repo, 'config', 'user.email', '']);
        const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await learnReviewsCommand(repo, { compile: true });
        await learnReviewsCommand(repo, { approveCheck: 'c-L1' });
        expect(err.mock.calls.flat().join('\n')).toContain('no git email is set in this checkout (git config user.email)');
        expect(readCompiledChecks(repo)[0].state).toBe('proposed');
        process.exitCode = 0;
    });

    it('refuses a promote or reject with no git email, so no decision is recorded as nobody', async () => {
        execFileSync('git', ['-C', repo, 'config', 'user.email', '']);
        const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const before = readLessons(repo)[0].evidence.length;
        await learnReviewsCommand(repo, { reject: 'L1' });
        expect(err.mock.calls.flat().join('\n')).toContain('no git email is set in this checkout (git config user.email)');
        expect(process.exitCode).toBe(1);
        expect(readLessons(repo)[0].evidence).toHaveLength(before);
        process.exitCode = 0;
    });
});

describe('rigour learn-reviews --use-wording', () => {
    it('lists a corrected wording beside a decided lesson, and takes it only on a person\'s word', async () => {
        const file = path.join(repo, '.rigour', 'review-lessons.json');
        const store = JSON.parse(fs.readFileSync(file, 'utf8'));
        store.lessons[0] = { ...store.lessons[0], suggestedText: 'Never call `fetchAll` in a request handler. Page it with a keyset.', suggestedWhy: 'parser fix' };
        fs.writeFileSync(file, JSON.stringify(store));
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await learnReviewsCommand(repo, { list: true });
        const listed = out.mock.calls.flat().join('\n');
        expect(listed).toContain('corrected wording (parser fix): Never call `fetchAll` in a request handler. Page it with a keyset.');
        expect(listed).toContain('rigour learn-reviews --use-wording L1');
        await learnReviewsCommand(repo, { useWording: 'L1' });
        expect(readLessons(repo)[0]).toMatchObject({ text: 'Never call `fetchAll` in a request handler. Page it with a keyset.', state: 'verified' });
        expect(readLessons(repo)[0].evidence.at(-1)).toMatchObject({ kind: 'reworded', author: 'ana@example.com' });
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await learnReviewsCommand(repo, { useWording: 'L1' });
        expect(process.exitCode).toBe(1);
        process.exitCode = 0;
    });
});

describe('rigour learn-reviews --use-wording --as', () => {
    it('says a candidate in a person\'s own words, and leaves promoting it to them', async () => {
        const file = path.join(repo, '.rigour', 'review-lessons.json');
        fs.writeFileSync(file, JSON.stringify({ version: 1, lessons: [{ id: 'P1', text: 'this again, see my last comment', file: '', symbols: [], state: 'candidate', createdAt: '', updatedAt: '', evidence: [{ kind: 'point', pr: 1, comment: 'c1', author: 'ann' }] }] }));
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await learnReviewsCommand(repo, { useWording: 'P1', as: 'Give every retry a limit and a backoff.' });
        expect(readLessons(repo)[0]).toMatchObject({ text: 'Give every retry a limit and a backoff.', state: 'candidate' });
        expect(out.mock.calls.flat().join('\n')).toContain('--promote P1 makes it a lesson');
        await learnReviewsCommand(repo, { useWording: 'P1', as: 'Short' });
        expect(err.mock.calls.flat().join('\n')).toContain('one sentence of 12 to 220 characters');
        expect(process.exitCode).toBe(1);
        process.exitCode = 0;
    });
});

describe('rigour learn-reviews --scope', () => {
    it('gives a lesson with no file the folder a person names, and lists it so', async () => {
        const file = path.join(repo, '.rigour', 'review-lessons.json');
        const store = JSON.parse(fs.readFileSync(file, 'utf8'));
        store.lessons[0].file = '';
        fs.writeFileSync(file, JSON.stringify(store));
        fs.mkdirSync(path.join(repo, 'src/orders'), { recursive: true });
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await learnReviewsCommand(repo, { scope: 'L1', to: 'src/orders' });
        await learnReviewsCommand(repo, { list: true });
        const said = out.mock.calls.flat().join('\n');
        expect(said).toContain('Reaches changes to src/orders/**: Never call');
        expect(said).toContain('[src/orders/**]');
    });

    it("widens a lesson to every change on a person's word, lists it so, and refuses a reach it does not know", async () => {
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await learnReviewsCommand(repo, { scope: 'L1', to: 'repo', why: 'raised on every service' });
        expect(readLessons(repo)[0]).toMatchObject({ scope: 'repo', state: 'verified' });
        expect(readLessons(repo)[0].evidence.at(-1)).toMatchObject({ kind: 'scoped', author: 'ana@example.com', detail: 'repo: raised on every service' });
        expect(out.mock.calls.flat().join('\n')).toContain('Reaches every change, as a team standard');
        await learnReviewsCommand(repo, { list: true });
        expect(out.mock.calls.flat().join('\n')).toContain('[every change]');
        await learnReviewsCommand(repo, { scope: 'L1', to: 'everywhere' });
        expect(err.mock.calls.flat().join('\n')).toContain('It is file, folder or repo, or a folder or glob of this repository');
        expect(process.exitCode).toBe(1);
        process.exitCode = 0;
    });
});

describe('rigour learn-reviews --list', () => {
    it('says why a lesson only review bots promoted is back to a candidate', async () => {
        const file = path.join(repo, '.rigour', 'review-lessons.json');
        const bot = (pr: number, author: string) => ({ kind: 'point', pr, comment: `c${pr}`, author, source: 'bot', prAuthor: `author-${pr}` });
        fs.writeFileSync(file, JSON.stringify({ version: 1, lessons: [{ id: 'B1', text: 'Add more tests.', file: 'src/load.ts', symbols: [], state: 'verified', promotedBy: 'recurrence', createdAt: '', updatedAt: '', evidence: [bot(1, 'rabbit[bot]'), bot(2, 'helper[bot]')] }] }));
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await learnReviewsCommand(repo, { list: true });
        expect(out.mock.calls.flat().join('\n')).toContain('back to candidate: only review bots raised it (no person)');
    });

    it('says who raised a candidate again and again and how to promote it, and promotes nothing itself', async () => {
        const file = path.join(repo, '.rigour', 'review-lessons.json');
        const person = (pr: number, author: string) => ({ kind: 'point', pr, comment: `c${pr}`, author, source: 'person', prAuthor: `author-${pr}` });
        fs.writeFileSync(file, JSON.stringify({ version: 1, lessons: [{ id: 'P1', text: 'Bound every retry.', file: 'src/load.ts', symbols: [], state: 'candidate', createdAt: '', updatedAt: '', evidence: [person(1, 'ann'), person(2, 'bob')] }] }));
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await learnReviewsCommand(repo, { list: true });
        expect(out.mock.calls.flat().join('\n')).toContain('raised by ann, bob on #1, #2: if it is how your team works, --promote P1');
        expect(readLessons(repo)[0].state).toBe('candidate');
    });

    it('hides candidates only review bots raised, counts them, and lists them with --include-bots', async () => {
        const file = path.join(repo, '.rigour', 'review-lessons.json');
        const point = (author: string, source: 'person' | 'bot') => ({ kind: 'point', pr: 3, comment: `c-${author}`, author, source, prAuthor: 'dev' });
        const candidate = (id: string, ...evidence: object[]) => ({ id, text: `lesson ${id}`, file: 'src/load.ts', symbols: [], state: 'candidate', createdAt: '', updatedAt: '', evidence });
        fs.writeFileSync(file, JSON.stringify({ version: 1, lessons: [candidate('Q1', point('rabbit[bot]', 'bot')), candidate('Q2', point('helper[bot]', 'bot')), candidate('P1', point('lead', 'person'), point('rabbit[bot]', 'bot'))] }));
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await learnReviewsCommand(repo, { list: true });
        const listed = out.mock.calls.flat().join('\n');
        expect(listed).toContain('P1');
        expect(listed).not.toContain('Q1');
        expect(listed).toContain('2 candidate(s) from review bots, hidden: --include-bots lists them.');
        out.mockClear();
        await learnReviewsCommand(repo, { list: true, includeBots: true });
        const all = out.mock.calls.flat().join('\n');
        expect(all).toContain('Q1');
        expect(all).toContain('Q2');
        expect(all).not.toContain('hidden');
    });

    it('keeps a bot-only candidate hidden after a later fix on its lines: outcome evidence never makes it a person\'s', async () => {
        const file = path.join(repo, '.rigour', 'review-lessons.json');
        const bot = { kind: 'point', pr: 3, comment: 'c-bot', author: 'rabbit[bot]', source: 'bot', prAuthor: 'dev' };
        const lines = { kind: 'lines', pr: 9, comment: 'lines-9-abc', author: '', detail: 'fixed later by abc "fix: x"' };
        fs.writeFileSync(file, JSON.stringify({ version: 1, lessons: [{ id: 'Q1', text: 'lesson Q1', file: 'src/load.ts', symbols: [], state: 'candidate', createdAt: '', updatedAt: '', evidence: [bot, lines] }] }));
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await learnReviewsCommand(repo, { list: true });
        const listed = out.mock.calls.flat().join('\n');
        expect(listed).not.toContain('Q1');
        expect(listed).toContain('1 candidate(s) from review bots, hidden');
    });
});

describe('rigour learn-reviews --not-a-rule and --take-back', () => {
    it('drops a one-off as not a rule, and takes a rejection back to a candidate', async () => {
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await learnReviewsCommand(repo, { notARule: 'L1', why: 'a task for that pull request' });
        expect(readLessons(repo)[0].state).toBe('dropped');
        expect(out.mock.calls.flat().join('\n')).toContain('the judges are told nothing');
        await learnReviewsCommand(repo, { takeBack: 'L1', why: 'changed my mind' });
        expect(readLessons(repo)[0].state).toBe('candidate');
        expect(readLessons(repo)[0].evidence.slice(-2).map(e => e.kind)).toEqual(['not-a-rule', 'took-back']);
        const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await learnReviewsCommand(repo, { takeBack: 'L1' });
        expect(err.mock.calls.flat().join('\n')).toContain('has no decision to take back');
        expect(process.exitCode).toBe(1);
        process.exitCode = 0;
    });
});

describe('a bot point with a later fix on its lines, in the people list', () => {
    it('stays hidden and counted under bots: the source-less outcome record never makes it a person\'s (6.12.4 leak shape)', async () => {
        fs.writeFileSync(path.join(repo, '.rigour', 'review-lessons.json'), JSON.stringify({ version: 1, lessons: [{
            id: 'B1', text: 'Consider guarding the null.', file: 'src/load.ts', symbols: [], state: 'candidate', createdAt: '', updatedAt: '',
            evidence: [
                { kind: 'point', pr: 3, comment: 'c-bot', author: 'review-tool[bot]', source: 'bot' },
                { kind: 'lines', pr: 3, comment: 'lines-3', author: '', detail: 'fixed later by abc123' },
            ],
        }] }));
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await learnReviewsCommand(repo, { list: true });
        const listed = out.mock.calls.flat().join('\n');
        expect(listed).not.toContain('B1');
        expect(listed).toContain('1 candidate(s) from review bots, hidden');
    });
});

describe('rigour learn-reviews and a trusted bot on a shared login', () => {
    it('warns once per run, before reading GitHub, that anyone running a workflow can post as it', async () => {
        fs.writeFileSync(path.join(repo, 'rigour.yml'), 'version: 1\nreview:\n  trusted_bots:\n    - login: github-actions[bot]\n      marker: "<!-- acme-review -->"\n    - login: acme-review[bot]\n');
        vi.stubEnv('GITHUB_TOKEN', 'test-token');
        const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const exitCode = process.exitCode;
        try {
            await learnReviewsCommand(repo, {});
        } finally {
            process.exitCode = exitCode;
            vi.unstubAllEnvs();
        }
        const warned = err.mock.calls.flat().map(String).filter(line => line.includes('review.trusted_bots lists'));
        expect(warned).toHaveLength(1);
        expect(warned[0]).toContain('github-actions[bot]');
        expect(warned[0]).not.toContain('acme-review[bot]');
    });
});

describe('rigour learn-reviews when GitHub refuses the token', () => {
    it('says the credentials were refused and exits 1', async () => {
        execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/acme/guessed-name.git']);
        vi.stubEnv('GH_TOKEN', '');
        vi.stubEnv('GITHUB_TOKEN', 'expired-token');
        vi.stubEnv('RIGOUR_OFFLINE', '');
        vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, json: async () => ({ message: 'Bad credentials' }) }));
        const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const exitCode = process.exitCode;
        let code: typeof process.exitCode;
        try {
            await learnReviewsCommand(repo, {});
            code = process.exitCode;
        } finally {
            process.exitCode = exitCode;
            vi.unstubAllEnvs();
            vi.unstubAllGlobals();
        }
        expect(code).toBe(1);
        const printed = err.mock.calls.flat().join('\n');
        expect(printed).toContain('GitHub refused the credentials of the token in GITHUB_TOKEN (HTTP 401');
        expect(printed).toContain('acme/guessed-name');
        expect(printed).not.toContain('expired-token');
        expect(out.mock.calls.flat().join('\n')).not.toContain('✔');
    });
});

describe('rigour learn-reviews and replies to Rigour\'s comments', () => {
    it('reads the reply the posted comment asks for, and lists the finding with the reason until a person decides', async () => {
        execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git']);
        const body = commentBody({ id: 'x', gate: 'Check then act', severity: 'high', provenance: 'deep-analysis', message: 'Two requests can both insert, says @lead.', file: 'src/load.ts', line: 3, suggestion: 'Use a unique key.', key: '0123456789abcdef' });
        const asked = /`(\/rigour not a bug because) …`/.exec(body)![1];
        const when = '2026-09-30T10:00:00Z';
        const comment = (id: number, login: string, text: string, over: object = {}) => ({ id, path: 'src/load.ts', original_line: 3, original_commit_id: 'abc', created_at: when, updated_at: when, author_association: 'MEMBER', user: { login, type: 'User' }, body: text, ...over });
        const pages: Record<string, unknown> = {
            '/pulls/7': { number: 7, merged_at: '2026-10-01T00:00:00Z', head: { sha: 'abc' }, user: { login: 'dev-a', type: 'User' } },
            '/pulls/7/comments': [comment(1, 'github-actions[bot]', body, { user: { login: 'github-actions[bot]', type: 'Bot' } }), comment(2, 'dev-a', `${asked} the job runs alone`, { in_reply_to_id: 1 })],
            '/pulls/7/commits': [], '/pulls/7/reviews': [],
        };
        vi.stubEnv('GITHUB_TOKEN', 'test-token');
        vi.stubEnv('GITHUB_API_URL', '');
        vi.stubGlobal('fetch', async (url: string) => { const page = pages[new URL(url).pathname.replace('/repos/acme/app', '')]; return { ok: !!page, status: page ? 200 : 404, json: async () => page }; });
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            await learnReviewsCommand(repo, { pr: '7' });
            expect(out.mock.calls.flat().join('\n')).toContain("Replies to Rigour's comments: 1 finding(s) overruled with a reason; 0 approved by someone with write access.");
            await learnReviewsCommand(repo, { list: true });
        } finally {
            vi.unstubAllEnvs();
            vi.unstubAllGlobals();
        }
        const found = readLessons(repo).find(l => l.finding === '0123456789abcdef')!;
        expect(found.text).toBe('Two requests can both insert, says @lead.');
        expect(out.mock.calls.flat().join('\n')).toContain(`Rigour's own finding; dev-a overruled it on #7: "the job runs alone". If they are right: --reject ${found.id}`);
    });

    it('says when people keep overruling a lesson, and what to do about it', async () => {
        const file = path.join(repo, '.rigour', 'review-lessons.json');
        const store = JSON.parse(fs.readFileSync(file, 'utf8'));
        for (const pr of [8, 9]) store.lessons[0].evidence.push({ kind: 'overruled', pr, comment: `reply-${pr}`, author: 'dev-a', source: 'person', detail: `ten rows at most in ${pr}` });
        fs.writeFileSync(file, JSON.stringify(store));
        const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await learnReviewsCommand(repo, { list: true });
        expect(out.mock.calls.flat().join('\n')).toContain('people keep overruling it, look at it again (--promote L1 keeps it, --reject L1 drops it). Last, dev-a overruled it on #9: "ten rows at most in 9"');
    });
});
