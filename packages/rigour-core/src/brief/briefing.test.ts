import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAgentEvents } from '../review/effectiveness.js';
import { type ReviewLesson } from '../review-learning/lessons.js';
import { seedLessons } from '../review-learning/seed-lessons.test-support.js';
import { readThread } from '../task/thread.js';
import { BRIEFING_MAX_ITEMS, briefFile, briefingText, briefTask, buildBriefing, buildFileBriefing, fileBriefingText, shortBriefingText } from './briefing.js';

let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
};
const lesson = (id: string, state: ReviewLesson['state'], file: string, text: string, symbols: string[], pr: number): ReviewLesson => ({
    id, text, file, symbols, state, evidence: [{ kind: 'outcome', pr, comment: 'c', author: 'senior', source: 'person' }],
} as ReviewLesson);

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    write('AGENTS.md', [
        '- Every job in `src/jobs/` must take `withLock()` before its first read; a job that reads first double-sends.',
        '',
        'Prefer `fetchWithTimeout()` over a bare call in `src/jobs/` when talking to partner APIs; a hung request blocks the queue.',
        '',
    ].join('\n'));
    write('services/billing/AGENTS.md', '- Every amount in `services/billing/` must be integer cents via `toCents()`; never a float.\n');
    write('src/jobs/retry.ts', 'export async function retryJob() {}\n');
    write('services/billing/charge.ts', 'export const charge = 1;\n');
    git('add', '-A');
    git('commit', '-qm', 'init');
    seedLessons(repo, [
        lesson('v1', 'verified', 'src/jobs/retry.ts', 'Bound the retry window at both ends: `updated_at` between since and until.', ['retryJob'], 12),
        lesson('c1', 'candidate', 'src/jobs/retry.ts', 'Log every retry at debug level in `retryJob`.', ['retryJob'], 13),
        lesson('r1', 'rejected', 'src/jobs/retry.ts', 'Wrap `retryJob` in a second try/catch.', ['retryJob'], 14),
    ]);
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('the briefing', () => {
    it('uses the current task and edit to distinguish lessons learned in the same file', () => {
        const file = 'src/jobs/retry.ts';
        const ids = (brief: ReturnType<typeof buildBriefing>) => brief.items.map(item => item.id);
        expect(ids(buildBriefing(repo, { goal: 'Refactor discount handling', files: [file] }))).not.toContain('lesson:v1');
        expect(ids(buildFileBriefing(repo, file, { written: 'function oldDiscount() {}' }))).not.toContain('lesson:v1');
        expect(ids(buildFileBriefing(repo, file, { written: 'await retryJob();' }))).toContain('lesson:v1');
    });

    it("gives the files' requirement rules first, then verified lessons, settled points, then guidance, each cited; never a candidate", () => {
        const briefing = buildBriefing(repo, { goal: 'retry the partner job with backoff', files: ['src/jobs/retry.ts'] });
        expect(briefing.items.map(i => [i.kind, i.requirement ?? false, i.cite])).toEqual([
            ['rule', true, 'AGENTS.md'],
            ['lesson', false, 'learned in PR #12'],
            ['settled', false, 'learned in PR #14'],
            ['rule', false, 'AGENTS.md'],
        ]);
        expect(briefing.items[1].text).toContain('Bound the retry window at both ends');
        expect(briefing.items.some(i => i.text.includes('debug level'))).toBe(false); // a candidate is not the team's yet
        // A team whose reviewer is shown candidates (review_lessons: all) is briefed with them too.
        expect(buildBriefing(repo, { goal: 'retry the partner job with backoff', files: ['src/jobs/retry.ts'], lessons: 'all' }).items.some(i => i.text.includes('debug level'))).toBe(true);
        expect(briefing.items.some(i => i.text.includes('integer cents'))).toBe(false); // billing's rule, not this task's folder
        // General guidance still carries the team's requirement through to the finish check.
        write('AGENTS.md', fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8') + '\nEvery partner retry job must log its backoff and the partner it retried for, always.\n');
        const advised = buildBriefing(repo, { goal: 'retry the partner job with backoff', files: ['src/jobs/retry.ts'] }).items;
        expect(advised.at(-1)).toMatchObject({ kind: 'rule', cite: 'AGENTS.md:5', text: 'Every partner retry job must log its backoff and the partner it retried for, always.' });
        expect(advised.at(-1)!.requirement).toBe(true);
        const text = briefingText(briefing);
        expect(text.split('\n')[1]).toMatch(/^1\. \[must\] Every job in `src\/jobs\/` must take `withLock\(\)`.* \(AGENTS\.md\)$/);
        expect(text).toContain('[settled] settled against, do not do or raise it: Wrap `retryJob` in a second try/catch. (learned in PR #14)');
    });

    it("serves a folder's own rules to a task in that folder, cited with the folder", () => {
        const briefing = buildBriefing(repo, { goal: 'charge in cents', files: ['services/billing/charge.ts'] });
        expect(briefing.items.map(i => i.cite)).toContain('services/billing/AGENTS.md, for services/billing/');
    });

    it('never gives more than ten items, and says nothing when nothing applies', () => {
        write('AGENTS.md', Array.from({ length: 30 }, (_, i) => `- Every job in \`src/jobs/\` must call \`step${i}()\` before \`retryJob\` reads.\n`).join('\n'));
        expect(buildBriefing(repo, { goal: 'retry job', files: ['src/jobs/retry.ts'], limit: 50 }).items).toHaveLength(BRIEFING_MAX_ITEMS);
        expect(buildBriefing(repo, { goal: 'retry job', files: ['src/jobs/retry.ts'], limit: 3 }).items).toHaveLength(3);
        const nothing = buildBriefing(repo, { goal: 'update the readme wording', files: ['README.md'] });
        expect(nothing.items).toEqual([]);
        expect(briefingText(nothing)).toBe('');
    });

    it("reads the task's likely files from the branch's own changes and the goal's words, and the goal from the branch when none is given", () => {
        git('checkout', '-qb', 'feat/retry-backoff');
        write('src/jobs/retry.ts', 'export async function retryJob() { return 1; }\n');
        git('commit', '-qam', 'work');
        const briefing = buildBriefing(repo);
        expect(briefing.goal).toBe('feat retry backoff');
        expect(briefing.files).toEqual(['src/jobs/retry.ts']);
        expect(buildBriefing(repo, { goal: 'charge the customer' }).files).toEqual(['src/jobs/retry.ts', 'services/billing/charge.ts']);
    });

    it("records what was briefed on the task's thread, by id", () => {
        git('checkout', '-qb', 'feat/retry');
        const briefing = briefTask(repo, { goal: 'retry', files: ['src/jobs/retry.ts'], session: 's1', agent: 'claude' });
        const [event] = readThread(repo)!.events;
        expect(event).toMatchObject({ kind: 'brief', session: 's1', agent: 'claude', items: briefing.items.length, ids: briefing.items.map(i => i.id), files: ['src/jobs/retry.ts'] });
    });

});

describe('a second briefing in one session', () => {
    const given = (input: Parameters<typeof buildBriefing>[1]) => new Set(buildBriefing(repo, input).items.map(i => i.id));

    it('leaves out what the agent was given already, and gives what is new', () => {
        const first = { goal: 'retry the partner job with backoff', files: ['src/jobs/retry.ts'] };
        const second = buildBriefing(repo, { goal: 'charge in cents', files: ['src/jobs/retry.ts', 'services/billing/charge.ts'], given: given(first) });
        expect(second.items.some(i => i.text.includes('integer cents'))).toBe(true);
        expect(second.items.filter(i => given(first).has(i.id))).toEqual([]);
        expect(briefingText(buildBriefing(repo, { ...first, given: given(first) }))).toBe('');
    });

    it('reaches past the rules given already to the ones that were not', () => {
        write('AGENTS.md', Array.from({ length: 12 }, (_, i) => `- Every job in \`src/jobs/\` must call \`step${i}()\` before it reads.\n`).join('\n'));
        const first = { goal: 'retry', files: ['src/jobs/retry.ts'] };
        expect(buildBriefing(repo, { ...first, given: given(first) }).items.filter(i => i.requirement)).toHaveLength(2);
    });
});

describe('the short briefing a subagent gets', () => {
    it('holds only the rules that stop the work, in about 1,000 characters', () => {
        write('AGENTS.md', Array.from({ length: 12 }, (_, i) => `- Every job in \`src/jobs/\` must call \`step${i}()\` before it reads anything at all, whatever its size, because a job that reads first can send twice.\n`).join('\n'));
        const text = shortBriefingText(buildBriefing(repo, { files: ['src/jobs/retry.ts'], short: true }));
        expect(text).toContain('1. [must] Every job in `src/jobs/` must call `step');
        expect(text.length).toBeLessThan(1000);
        expect(shortBriefingText(buildBriefing(repo, { files: ['README.md'], short: true }))).toBe('');
    });
});

describe('a briefing in the event log Studio reads', () => {
    it('records what each briefing told the agent: its items by text and id, how many are rules, and the files', () => {
        briefTask(repo, { goal: 'retry the partner job with backoff', files: ['src/jobs/retry.ts'] });
        briefFile(repo, 'src/jobs/retry.ts', { session: 's1' });
        const served = readAgentEvents(repo).filter(e => e.type === 'lessons_served');
        expect(served).toHaveLength(2);
        for (const event of served) {
            expect(event).toMatchObject({ via: 'brief', files: ['src/jobs/retry.ts'] });
            expect(event.ids).toHaveLength(event.lessons!.length);
            expect(event.rules).toBeGreaterThan(0);
            expect(event.lessons!.some(text => text.includes('withLock()'))).toBe(true);
        }
    });
});

describe('a briefing asked for from a subfolder', () => {
    it('names files and rules as the repository does, so a folder rule still applies', () => {
        const fromRoot = briefTask(repo, { goal: 'retry the partner job with backoff' });
        const fromSub = briefTask(path.join(repo, 'src'), { goal: 'retry the partner job with backoff' });
        expect(fromSub.files).toEqual(fromRoot.files);
        expect(fromSub.files).toContain('src/jobs/retry.ts'); // not jobs/retry.ts
        expect(fromSub.items.map(i => i.text)).toEqual(fromRoot.items.map(i => i.text));
        expect(fromSub.items.some(i => i.text.includes('withLock()'))).toBe(true);
    });
});

describe("a file's briefing, on the agent's first edit of it", () => {
    it("gives at most three items: the file's requirement rules, its lessons and settled points first; never another file's", () => {
        const briefing = buildFileBriefing(repo, 'src/jobs/retry.ts');
        expect(briefing.items.map(i => [i.kind, i.cite])).toEqual([['rule', 'AGENTS.md'], ['lesson', 'learned in PR #12'], ['settled', 'learned in PR #14']]);
        expect(briefing.items.some(i => i.text.includes('fetchWithTimeout'))).toBe(false); // guidance only where the team's word leaves room
        expect(fileBriefingText(briefing).split('\n')[0]).toBe('Rigour, before you edit src/jobs/retry.ts: what this team asks of this file.');
        expect(buildFileBriefing(repo, 'services/billing/charge.ts').items.map(i => i.cite)).toEqual(['services/billing/AGENTS.md, for services/billing/']);
        expect(buildFileBriefing(repo, 'README.md').items).toEqual([]);
        expect(fileBriefingText(buildFileBriefing(repo, 'README.md'))).toBe('');
        expect(buildFileBriefing(repo, 'src/jobs/retry.ts', { lessons: 'all' }).items.length).toBe(3); // still three, with candidates in play
    });

    it('records the file it briefed on the thread', () => {
        git('checkout', '-qb', 'feat/retry');
        briefFile(repo, 'src/jobs/retry.ts', { session: 's9', agent: 'claude' });
        expect(readThread(repo)!.events[0]).toMatchObject({ kind: 'brief', file: 'src/jobs/retry.ts', session: 's9', items: 3, files: ['src/jobs/retry.ts'] });
    });

    it('serves an over-long rule by its first sentence and where the whole rule is, and keeps the briefing within its budget', () => {
        const long = `Every job in \`src/jobs/\` must page its reads with a keyset. ${'It reads the last key it saw, never an offset, and stops at the page size it was given. '.repeat(6)}`;
        write('AGENTS.md', `# Jobs\n\n${long}\n`);
        const items = buildFileBriefing(repo, 'src/jobs/retry.ts').items.filter(i => i.kind === 'rule');
        expect(items[0].text).toBe('Every job in `src/jobs/` must page its reads with a keyset. (full rule: AGENTS.md:3)');
        // Ten rules near the per-item limit pass the briefing's budget: the rest wait for the reviewer.
        write('AGENTS.md', Array.from({ length: 10 }, (_, i) => `- Rule ${i}: every job in \`src/jobs/\` must ${'check its inputs and its limits before it reads or writes anything '.repeat(5)}`).join('\n'));
        const briefing = buildBriefing(repo, { files: ['src/jobs/retry.ts'], goal: 'retry' });
        expect(briefing.items.length).toBeLessThan(10);
        expect(briefing.items.reduce((n, i) => n + i.text.length + i.cite.length, 0)).toBeLessThanOrEqual(3000);
    });
});


describe('a briefing on a repository with no Rigour record yet', () => {
    let cold: string;
    const run = (...args: string[]) => execFileSync('git', ['-C', cold, ...args], { encoding: 'utf8' }).trim();
    const put = (file: string, text: string) => {
        fs.mkdirSync(path.dirname(path.join(cold, file)), { recursive: true });
        fs.writeFileSync(path.join(cold, file), text);
    };
    const commit = (subject: string, files: string[]) => {
        for (const file of files) put(file, `${fs.existsSync(path.join(cold, file)) ? fs.readFileSync(path.join(cold, file), 'utf8') : ''}${subject}\n`);
        run('add', '-A');
        run('commit', '-qm', subject);
    };
    beforeEach(() => {
        cold = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-cold-'));
        run('init', '-q', '-b', 'main');
        run('config', 'user.email', 't@example.com');
        run('config', 'user.name', 't');
        run('config', 'commit.gpgsign', 'false');
        put('package.json', JSON.stringify({ scripts: { build: 'tsc', test: 'vitest run', lint: 'eslint .' } }));
        put('pnpm-lock.yaml', '');
        put('.github/copilot-instructions.md', '- Never import from `dist/`; import the sources so a build is never needed to run the tests.\n- Every new option must be documented in the reference before it ships.\n');
        commit('feat: the css plugin', ['src/plugins/css.ts', 'src/plugins/css.test.ts', 'test/fixtures/css/a.css']);
        commit('fix(css): keep url() paths relative', ['src/plugins/css.ts', 'src/plugins/css.test.ts']);
        commit('feat: the server', ['src/server.ts']);
        commit('fix(css): do not inline large assets', ['src/plugins/css.ts', 'src/plugins/css.test.ts']);
        commit('docs: readme', ['README.md']);
    });
    afterEach(() => fs.rmSync(cold, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

    it("briefs from what the repository holds: its commands, the task's past fixes and companion files, its rules summarized; each cited", () => {
        const briefing = buildBriefing(cold, { goal: 'fix the css url handling' });
        // The code the goal names and history keeps changing comes before a fixture that only shares a name.
        expect(briefing.files.slice(0, 2)).toEqual(['src/plugins/css.ts', 'src/plugins/css.test.ts']);
        expect(briefing.files).toContain('test/fixtures/css/a.css');
        expect(briefing.items.map(i => [i.kind, i.cite])).toEqual([
            ['commands', 'package.json scripts, pnpm-lock.yaml'],
            ['fix', 'git log of `src/plugins/css.ts`, last 5 commits'],
            ['co-change', 'git log of `src/plugins/css.ts`, last 5 commits'],
            ['rule', '.github/copilot-instructions.md:2'],
        ]);
        expect(briefing.items[1].text).toMatch(/^Past fixes here, read them before changing this code: `[0-9a-f]+` fix\(css\): do not inline large assets \(\d{4}-\d\d-\d\d\); `[0-9a-f]+` fix\(css\): keep url\(\) paths relative/);
        expect(briefing.items[2].text).toBe('Usually changes together with `src/plugins/css.ts`: `src/plugins/css.test.ts` (3 of 3 commits). Check whether your change needs them too.');
        // The rule that names a path is about that path, not advice for every task.
        expect(briefing.items.some(i => i.text.includes('dist/'))).toBe(false);
        expect(briefingText(briefing).split('\n')).toHaveLength(5);
        // Studio counts none of it as a lesson the team learned: it is all the repository's own word.
        briefTask(cold, { goal: 'fix the css url handling' });
        const [served] = readAgentEvents(cold).filter(e => e.type === 'lessons_served');
        expect(served).toMatchObject({ via: 'brief', rules: 4 });
        expect(served.lessons).toHaveLength(4);
    });

    it("reads no files from the default branch's name, and still gives the commands and rules for any task", () => {
        const briefing = buildBriefing(cold);
        expect(briefing.goal).toBe('main');
        expect(briefing.files).toEqual([]);
        expect(briefing.items.map(i => i.kind)).toEqual(['commands', 'rule']);
    });

    it("gives a file's past fixes and companion files on its first edit, when no rule or lesson names it", () => {
        const briefing = buildFileBriefing(cold, 'src/plugins/css.ts');
        expect(briefing.items.map(i => i.kind)).toEqual(['fix', 'co-change']);
        expect(fileBriefingText(briefing).split('\n')[0]).toBe('Rigour, before you edit src/plugins/css.ts: what this team asks of this file, and what its history shows.');
        expect(fileBriefingText(briefing)).toContain('2. Usually changes together with `src/plugins/css.ts`: `src/plugins/css.test.ts`');
        expect(buildFileBriefing(cold, 'src/brand-new.ts').items.map(i => i.kind)).toEqual(['fix']); // its folder's fixes
        expect(buildFileBriefing(cold, 'README.md').items).toEqual([]);
    });
});
