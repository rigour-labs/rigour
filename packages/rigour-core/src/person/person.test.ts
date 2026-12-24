import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerQuestion } from './answer.js';
import { decidedKeys, decisionOn, recordDecision } from './decisions.js';
import { personDir } from './person-dir.js';
import { askPerson, openQuestions, questionForSession, typedAnswer, withdrawQuestion, type NewQuestion } from './questions.js';

const pat = { by: 'pat@example.com', via: 'studio' as const };
const lesson: NewQuestion = { kind: 'lesson', key: 'l1', ask: 'Always page with a cursor here?', evidence: ['src/list.ts: you changed offset to cursor'] };

let repo: string;
beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-person-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
    git('init', '-q', '-b', 'main');
    git('-c', 'user.email=p@x.y', '-c', 'user.name=P', 'commit', '-q', '--allow-empty', '-m', 'init');
});

afterEach(() => vi.restoreAllMocks());

function worktree(): string {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-person-wt-')), 'wt');
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'other', dir], { cwd: repo, stdio: 'ignore' });
    return dir;
}

describe('what a person decided', () => {
    it('that an agent\'s sandbox may not write says so, and how to go on', () => {
        vi.spyOn(fs, 'mkdirSync').mockImplementation(() => { throw Object.assign(new Error('EPERM: operation not permitted, mkdir'), { code: 'EPERM' }); });
        expect(() => askPerson(repo, lesson)).toThrow(/kept outside the repository, in .*\(EPERM\).*ask for approval/);
    });

    it('counts the last word on a thing, and one kind never answers for another', () => {
        recordDecision(repo, { kind: 'habit', key: 'k', answer: 'yes', ...pat });
        recordDecision(repo, { kind: 'habit', key: 'k', answer: 'no', ...pat, note: 'we moved off it' });
        expect(decisionOn(repo, 'habit', 'k')).toMatchObject({ answer: 'no', note: 'we moved off it' });
        expect(decisionOn(repo, 'lesson', 'k')).toBeUndefined();
        expect([...decidedKeys(repo, 'habit')]).toEqual([]);
        expect([...decidedKeys(repo, 'habit', 'no')]).toEqual(['k']);
    });

    it('holds in every worktree and subfolder, and is kept outside the repository', () => {
        recordDecision(repo, { kind: 'dismissal', key: 'f1', answer: 'yes', ...pat });
        fs.mkdirSync(path.join(repo, 'packages'));
        expect(decisionOn(worktree(), 'dismissal', 'f1')).toBeDefined();
        expect(decisionOn(path.join(repo, 'packages'), 'dismissal', 'f1')).toBeDefined();
        expect(path.relative(repo, personDir(repo)).startsWith('..')).toBe(true);
    });
});

describe('what waits for a person', () => {
    it('is asked once: the same question again keeps its id and code, with the newer evidence', () => {
        const first = askPerson(repo, lesson)!;
        const again = askPerson(repo, { ...lesson, evidence: ['src/list.ts', 'src/orders.ts'] })!;
        expect(again).toMatchObject({ id: first.id, code: first.code, evidence: ['src/list.ts', 'src/orders.ts'] });
        expect(openQuestions(repo)).toHaveLength(1);
    });

    it('is never asked again once answered, whichever way', () => {
        const { id } = askPerson(repo, lesson)!;
        expect(answerQuestion(repo, id, { answer: 'no', ...pat }).decision).toMatchObject({ kind: 'lesson', key: 'l1', answer: 'no' });
        expect(openQuestions(repo)).toEqual([]);
        expect(askPerson(repo, lesson)).toBeUndefined();
        expect(() => answerQuestion(repo, id, { answer: 'yes', ...pat })).toThrow(/answered already/);
    });

    it('goes when what it was about is gone', () => {
        askPerson(repo, lesson);
        withdrawQuestion(repo, 'lesson', 'l1');
        expect(openQuestions(repo)).toEqual([]);
    });

    it('comes up once per session, and never for a plan, which is asked about when it is made', () => {
        askPerson(repo, { ...lesson, kind: 'plan', key: 'p1' });
        expect(questionForSession(repo, 's1')).toBeUndefined();
        askPerson(repo, lesson);
        askPerson(repo, { ...lesson, key: 'l2' });
        expect(questionForSession(repo, 's1')).toMatchObject({ key: 'l1' });
        expect(questionForSession(repo, 's1')).toBeUndefined();
        expect(questionForSession(repo, 's2')).toBeDefined();
    });

    it('is answered in a chat by its code alone: a plain yes, another number or a sentence with one in it is not an answer', () => {
        const { code } = askPerson(repo, lesson)!;
        const other = code === '1234' ? '1235' : '1234';
        expect(typedAnswer(repo, `yes ${code}`)).toMatchObject({ answer: 'yes', question: { key: 'l1' } });
        expect(typedAnswer(repo, ` No ${code}, only in the admin pages`)).toMatchObject({ answer: 'no', note: 'only in the admin pages' });
        for (const said of ['yes', `yes ${other}`, `port ${code} says yes`, `yes ${code}0`]) expect(typedAnswer(repo, said), said).toBeUndefined();
    });
});
