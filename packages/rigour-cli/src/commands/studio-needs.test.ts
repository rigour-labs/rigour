import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { approvePlan, askPerson, decisionOn, endPlan, openQuestions, planInForce, proposePlan, readLessons } from '@rigour-labs/core';
import { answerFromStudio, studioNeeds } from './studio-needs.js';
import { loadLearning } from './studio-learning.js';
import { loadWeek } from './studio-week.js';

let repo: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
beforeEach(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-needs-')));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'pat@example.com');
    git('config', 'commit.gpgsign', 'false');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src/sync.ts'), 'export const sync = 1;\n');
    git('add', '-A');
    git('-c', 'user.name=Pat', 'commit', '-qm', 'init');
    git('switch', '-q', '-c', 'feat/sync');
});
afterEach(() => { delete process.env.CLAUDECODE; });

const HABIT = { about: 'errors', files: 'src/**/*.ts' };
const habit = () => askPerson(repo, { kind: 'habit', key: 'code:errors=ApiError@src', ask: 'Is that how?', evidence: ['Does: src/a.ts'], proposal: 'Throw `ApiError`.', data: { habit: HABIT, points: [] } })!;
const PLAN = '# Keep the sync state\n\n1. Write the state in `src/sync.ts`\n2. Read it back\n\n## Not included\n\n- The dashboard\n';

describe('what needs a person in Studio', () => {
    it('is every open question with its evidence and words, and never the code or the paths an answer needs', () => {
        const { code } = habit();
        askPerson(repo, { kind: 'wording', key: 'w', ask: 'Say this rule more clearly?', evidence: ['AGENTS.md:3'], proposal: 'Every job must take `withLock()`.', data: { old: 'Jobs should be safe.', at: '/home/pat' } });
        proposePlan(repo, PLAN);
        const { questions } = loadWeek(repo);
        expect(questions.map(q => [q.kind, q.proposal, q.old])).toEqual([['habit', 'Throw `ApiError`.', undefined], ['wording', 'Every job must take `withLock()`.', 'Jobs should be safe.'], ['plan', PLAN, undefined]]);
        const sent = JSON.stringify(questions);
        for (const kept of [code, '/home/pat', repo]) expect(sent).not.toContain(kept);
    });

    it('is answered as in the terminal: recorded with who, where and why, and carried out', async () => {
        const { id } = habit();
        expect(answerFromStudio(repo, { id, answer: 'yes', reason: ' since May ' })).toEqual({ did: expect.stringContaining('Throw `ApiError`.') });
        expect(decisionOn(repo, 'habit', 'code:errors=ApiError@src')).toMatchObject({ answer: 'yes', by: 'pat@example.com', via: 'studio', note: 'since May' });
        expect(readLessons(repo)).toMatchObject([{ state: 'verified', habit: HABIT }]);
        expect((await loadLearning(repo)).lessons).toMatchObject([{ learnedFrom: 'From a habit of your team, for `src/**/*.ts`', canTakeBack: true }]);
        expect(studioNeeds(repo).questions).toEqual([]);
        expect(() => answerFromStudio(repo, { id, answer: 'yes' })).toThrow(/answered already/);
        const plan = proposePlan(repo, PLAN);
        if ('refused' in plan) throw new Error(plan.refused);
        answerFromStudio(repo, { id: plan.question.id, answer: 'yes' });
        expect(planInForce(repo)?.plan.via).toBe('studio');
    });

    it('is refused from a Studio an agent started, without a git email, and for anything but yes or no', () => {
        const { id } = habit();
        expect(() => answerFromStudio(repo, { id, answer: 'maybe' })).toThrow(/yes or no/);
        expect(() => answerFromStudio(repo, { answer: 'yes' })).toThrow(/id/);
        process.env.CLAUDECODE = '1';
        expect(() => answerFromStudio(repo, { id, answer: 'yes' })).toThrow(/Claude Code/);
        delete process.env.CLAUDECODE;
        git('config', 'user.email', '');
        expect(() => answerFromStudio(repo, { id, answer: 'yes' })).toThrow(/git email/);
        expect(openQuestions(repo)).toHaveLength(1);
    });

    it('comes with the approved plan in short, for a week after it ended', () => {
        expect(studioNeeds(repo).plan).toBeUndefined();
        const { here } = approvePlan(repo, PLAN, { by: 'pat@example.com', via: 'terminal' })!;
        expect(studioNeeds(repo).plan).toMatchObject({ goal: 'Keep the sync state', branch: 'feat/sync', by: 'pat@example.com', stops: true, files: ['src/sync.ts'], notIncluded: ['The dashboard'], added: [], steps: [{ id: 1, done: false }, { id: 2 }] });
        endPlan(here, 'a person ended it');
        expect(studioNeeds(repo).plan).toMatchObject({ ended: 'a person ended it' });
        expect(studioNeeds(repo, new Date(Date.now() + 8 * 24 * 60 * 60_000)).plan).toBeUndefined();
    });
});
