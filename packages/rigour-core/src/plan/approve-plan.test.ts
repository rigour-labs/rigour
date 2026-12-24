import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import { answerQuestion } from '../person/answer.js';
import { decisionOn } from '../person/decisions.js';
import { openQuestions } from '../person/questions.js';
import { allowFiles, approvePlan, askForFiles, endIfMerged, endPlan, proposePlan } from './approve-plan.js';
import { outsidePlan } from './plan-guard.js';
import { planRecord } from './plan-record.js';
import { planInForce } from './plan-store.js';
import { approved, repoWith } from './test-helpers.test-support.js';

const FILES = { 'src/sync/job.ts': 'export const job = 1;\n', 'src/sync/label.ts': 'export const label = 1;\n', 'src/api/routes.ts': 'export {};\n', 'package.json': '{}' };
const PLAN = '# Retry a failed sync\n1. Retry in `src/sync/job.ts`\n2. Say so in `src/sync/label.ts`\n## Out of scope\n- `src/api/`\n';
const pat = { by: 'pat@example.com', via: 'studio' as const };
const outside = (dir: string, ...files: string[]) => outsidePlan(planInForce(dir)!, files).map(o => o.file);

/** Whole repositories, branches and merges: a slow runner passes the default. */
vi.setConfig({ testTimeout: 30_000 });

describe('a plan comes into force by a person\'s yes only', () => {
    it('proposed, it holds nothing; answered, it does, in every folder of the checkout, and outside the repository', () => {
        const { dir, git } = repoWith(FILES);
        const put = proposePlan(dir, PLAN);
        expect(planInForce(dir)).toBeUndefined();
        const id = 'question' in put ? put.question.id : '';
        expect(answerQuestion(dir, id, { answer: 'yes', ...pat }).did).toContain('src/sync/job.ts');
        expect(planInForce(path.join(dir, 'src/sync/new-file.ts'))?.plan).toMatchObject({ by: 'pat@example.com', via: 'studio', content: { goal: 'Retry a failed sync' } });
        expect(git('status', '--porcelain')).toBe('');
        expect(openQuestions(dir)).toEqual([]);
    });

    it('a no leaves nothing in force and the same plan is not asked again; a changed one takes its place', () => {
        const { dir } = repoWith(FILES);
        const first = proposePlan(dir, PLAN);
        const second = proposePlan(dir, `${PLAN}\n- also the README.md`);
        expect(openQuestions(dir)).toHaveLength(1);
        answerQuestion(dir, 'question' in second ? second.question.id : '', { answer: 'no', ...pat });
        expect(planInForce(dir)).toBeUndefined();
        expect(proposePlan(dir, `${PLAN}\n- also the README.md`)).toMatchObject({ refused: expect.stringContaining('already said no') });
        expect('question' in first && 'question' in proposePlan(dir, PLAN)).toBe(true);
    });

    it('tells the person once what holds, and where a big plan could be cut', () => {
        const { dir } = repoWith(FILES);
        expect(approvePlan(dir, PLAN, pat)!.tell).toEqual([expect.stringContaining('2 step(s), src/sync/job.ts, src/sync/label.ts')]);
        const steps = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}. Change \`src/f${i}.ts\``).join('\n');
        expect(approvePlan(dir, steps(4), pat)!.tell.join(' ')).not.toContain('too big');
        expect(approvePlan(dir, steps(6), pat)!.tell.join(' ')).toContain('steps 1-4, then steps 5-6');
    });

    it('a plan that names no file says so and stops no edit', () => {
        const { dir } = repoWith(FILES);
        expect(approvePlan(dir, 'Make the label friendlier.', pat)!.tell[0]).toContain('names no file');
        expect(outside(dir, 'src/api/routes.ts')).toEqual([]);
    });
});

describe('another plan on the same branch', () => {
    it('replaces the one in force: a small plan for a round of fixes holds the round to itself', () => {
        const repo = repoWith(FILES);
        approved(repo, PLAN);
        const { tell } = approvePlan(repo.dir, '1. Fix the wording in `src/sync/label.ts`', pat)!;
        expect(tell.join(' ')).toContain('replaces the earlier plan');
        expect(outside(repo.dir, 'src/sync/label.ts', 'src/sync/job.ts')).toEqual(['src/sync/job.ts']);
        expect(planRecord(repo.dir)!.earlier).toMatchObject([{ goal: 'Retry a failed sync', ended: 'replaced by a new plan' }]);
    });

    it('keeps the earlier one when it says it adds to it, and its files when it names none', () => {
        const repo = repoWith(FILES);
        approved(repo, PLAN);
        approvePlan(repo.dir, 'This adds to the approved plan.\n1. Expose it in `package.json`', pat);
        expect(outside(repo.dir, 'src/sync/job.ts', 'package.json', 'src/other.ts')).toEqual(['src/other.ts']);
        expect(planInForce(repo.dir)!.plan.content.steps.map(s => s.id)).toEqual([1, 2, 3]);
        approvePlan(repo.dir, 'Make the wording friendlier.', pat);
        expect(outside(repo.dir, 'src/sync/label.ts', 'src/other.ts')).toEqual(['src/other.ts']);
    });
});

describe('how long it holds', () => {
    it('goes with a branch made for it right after, and leaves the main branch', () => {
        const repo = repoWith(FILES, 'main');
        approved(repo, PLAN);
        repo.git('switch', '-q', '-c', 'feat/retry');
        expect(planInForce(repo.dir)).toMatchObject({ branch: 'feat/retry', plan: { onMain: false } });
        const second = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-wt-')), 'wt');
        repo.git('worktree', 'add', '-q', '-b', 'feat/other-half', second, 'main');
        expect(planInForce(second)?.plan.content.goal).toBe('Retry a failed sync');
        repo.git('switch', '-q', 'main');
        expect(planInForce(repo.dir)).toBeUndefined();
    });

    it('does not go with a branch made from other work', () => {
        const repo = repoWith(FILES, 'main');
        approved(repo, PLAN);
        repo.git('commit', '-q', '--allow-empty', '-m', 'other');
        repo.git('switch', '-q', '-c', 'feat/elsewhere');
        expect(planInForce(repo.dir)).toBeUndefined();
    });

    it('on the main branch holds the session it was approved in, on another branch every session', () => {
        const main = repoWith(FILES, 'main');
        approved(main, PLAN, 's1');
        expect([planInForce(main.dir, 's1'), planInForce(main.dir, 's2')].map(Boolean)).toEqual([true, false]);
        const branch = repoWith(FILES);
        approved(branch, PLAN, 's1');
        expect(planInForce(branch.dir, 's2')).toBeDefined();
    });

    it('ends when the branch is merged, squashed too, and not because main moved', () => {
        const repo = repoWith(FILES);
        const here = approved(repo, PLAN);
        repo.git('switch', '-q', 'main');
        repo.write('src/api/routes.ts', 'export const a = 1;\n');
        repo.git('commit', '-qam', 'main moved');
        repo.git('switch', '-q', 'feat/sync');
        repo.git('merge', '-q', 'main');
        expect(endIfMerged(here)).toBe(false);
        repo.write('src/sync/job.ts', 'export const job = 2;\n');
        repo.git('commit', '-qam', 'retry');
        expect(endIfMerged(here)).toBe(false);
        repo.git('switch', '-q', 'main');
        repo.git('merge', '-q', '--squash', 'feat/sync');
        repo.git('commit', '-qm', 'retry (#1)');
        repo.git('switch', '-q', 'feat/sync');
        expect(endIfMerged(here)).toBe(true);
        expect(planInForce(repo.dir)).toBeUndefined();
    });

    it('does not end when main is brought in before any work is done', () => {
        const repo = repoWith(FILES);
        const here = approved(repo, PLAN);
        repo.git('switch', '-q', 'main');
        repo.write('src/sync/job.ts', 'export const job = 3;\n');
        repo.git('commit', '-qam', 'a colleague changed the same file');
        repo.git('switch', '-q', 'feat/sync');
        repo.git('merge', '-q', 'main');
        expect(endIfMerged(here)).toBe(false);
        expect(outside(repo.dir, 'src/other.ts')).toEqual(['src/other.ts']);
    });

    it('stays with the work through a detached HEAD, a branch made from the branch, and a new name', () => {
        const repo = repoWith(FILES);
        approved(repo, PLAN);
        repo.write('src/sync/job.ts', 'export const job = 2;\n');
        repo.git('commit', '-qam', 'step 1');
        const at = () => planInForce(repo.dir)?.branch;
        repo.git('checkout', '-q', '--detach');
        expect(at()).toBe('feat/sync');
        expect(proposePlan(repo.dir, PLAN)).toMatchObject({ refused: expect.stringContaining('not a branch') });
        repo.git('switch', '-q', 'feat/sync');
        repo.git('switch', '-q', '-c', 'feat/y');
        expect(at()).toBe('feat/y');
        repo.git('branch', '-m', 'feat/z');
        expect([at(), planRecord(repo.dir)?.inForce]).toEqual(['feat/z', true]);
    });

    it('is not taken to a branch another session makes later, nor from the session that has it', () => {
        const repo = repoWith(FILES, 'main');
        approved(repo, PLAN, 's1');
        const wt = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-wt-')), 'wt');
        execFileSync('git', ['worktree', 'add', '-q', '-b', 'fix/unrelated', wt], { cwd: repo.dir, stdio: 'ignore', env: { ...process.env, GIT_COMMITTER_DATE: `@${Math.floor(Date.now() / 1000) + 3600} +0000` } });
        expect(planInForce(wt, 's2')).toBeUndefined();
        expect(planInForce(wt)).toBeUndefined();
        expect(planInForce(wt, 's1')).toBeDefined();
        expect(planInForce(repo.dir, 's1')).toBeDefined();
    });

    it('a person ends it', () => {
        const repo = repoWith(FILES);
        endPlan(approved(repo, PLAN), 'ended by pat');
        expect(planInForce(repo.dir)).toBeUndefined();
        expect(planRecord(repo.dir)).toMatchObject({ inForce: false, ended: { why: 'ended by pat' } });
    });
});

describe('something outside the plan', () => {
    it('is let in by a yes, with who and why, and stays out by a no', () => {
        const repo = repoWith(FILES);
        const here = approved(repo, PLAN);
        const question = askForFiles(here, ['src/other.ts', 'src/api/routes.ts'], 'the retry needs a route')!;
        expect(question.evidence).toEqual(['The plan: Retry a failed sync', 'src/api/routes.ts: the plan leaves out "`src/api/`"', 'The AI says why: the retry needs a route']);
        answerQuestion(repo.dir, question.id, { answer: 'yes', ...pat });
        expect(outside(repo.dir, 'src/other.ts', 'src/api/routes.ts')).toEqual([]);
        expect(planInForce(repo.dir)!.plan).toMatchObject({ extras: [{ file: 'src/api/routes.ts', by: 'pat@example.com', why: 'the retry needs a route' }, { file: 'src/other.ts' }], news: [expect.stringContaining('said yes')] });
        const no = askForFiles(planInForce(repo.dir)!, ['src/third.ts'])!;
        answerQuestion(repo.dir, no.id, { answer: 'no', ...pat });
        expect(outsidePlan(planInForce(repo.dir)!, ['src/third.ts'])).toEqual([{ file: 'src/third.ts', refused: true }]);
        expect(askForFiles(planInForce(repo.dir)!, ['src/third.ts'])).toBeUndefined();
    });

    it('asked together takes the place of the questions asked one by one', () => {
        const repo = repoWith(FILES);
        const here = approved(repo, PLAN);
        askForFiles(here, ['a.ts']);
        askForFiles(here, ['b.ts']);
        askForFiles(here, ['a.ts', 'b.ts', 'c.ts'], 'one reason');
        expect(openQuestions(repo.dir)).toHaveLength(1);
    });

    it('a yes in the agent\'s own prompt is on the record too', () => {
        const repo = repoWith(FILES);
        const here = approved(repo, PLAN);
        allowFiles(here, ['src/other.ts'], { by: 'pat@example.com', via: 'chat' });
        expect(decisionOn(repo.dir, 'plan-extra', `${here.plan.id}:src/other.ts`)).toMatchObject({ answer: 'yes', via: 'chat' });
    });

    it('is not what follows from the plan: tests, lockfiles, a barrel that passes it on, other languages, ignored files', () => {
        const repo = repoWith({ ...FILES, '.gitignore': 'out/\n', 'locales/en.json': '{}' });
        const here = approved(repo, `${PLAN.replace('2. Say', '2. `locales/en.json`\n3. Say')}`);
        const free = ['src/sync/job.test.ts', 'pnpm-lock.yaml', 'CHANGELOG.md', 'locales/de.json', 'locales/pt-BR.json', 'out/bundle.js', 'app/test_job.py'];
        expect(outsidePlan(here, free)).toEqual([]);
        expect(outsidePlan(here, ['src/sync/index.ts'], () => ({ added: "export * from './job.js';\nexport { label } from './label.js';" }))).toEqual([]);
        expect(outsidePlan(here, ['src/sync/index.ts'], () => ({ added: 'export const busy = true;' }))).toHaveLength(1);
        expect(outsidePlan(here, ['src/sync/index.ts'], () => ({ added: "export * from './job.js';", removed: 'export const auth = check();' }))).toHaveLength(1);
        expect(outsidePlan(here, ['src/api/routes.test.ts'])).toEqual([{ file: 'src/api/routes.test.ts', excluded: '`src/api/`' }]);
    });
});
