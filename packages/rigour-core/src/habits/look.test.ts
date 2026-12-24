import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { briefFile, buildBriefing } from '../brief/briefing.js';
import { answerQuestion } from '../person/answer.js';
import { openQuestions } from '../person/questions.js';
import { decideLesson, mergeLessons, readLessons, updateLessons, type ReviewLesson } from '../review-learning/lessons.js';
import { proposeCompiledChecks } from '../review-learning/compiled-lessons.js';
import { exportLessons } from '../review-learning/lesson-export.js';
import { lessonsForDiff, rejectedForDiff } from '../review-learning/team-lessons.js';
import { buildReviewTask } from '../review/review-task.js';
import { many, removeTeamRepos, teamRepo } from './fixtures/team-repo.js';
import { knownHabits } from './known.js';
import { beginHabitsLook, lookForHabits } from './look.js';

afterEach(removeTeamRepos);

const pat = { by: 'pat@example.com', via: 'studio' as const };
const HOUR = 60 * 60_000;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'ignore' });
const card = (word: string) => `import type { User } from '../types';\n\ntype CardProps = { user: User };\n\nexport function ${word}Card({ user }: CardProps) {\n    return <b>{user.name}</b>;\n}\n`;
const cards = (count = 24) => many(count, word => [`src/ui/${word}Card.tsx`, card(word)]);
const lowerCards = (count: number) => many(count, word => [`src/ui/${word.toLowerCase()}-card.tsx`, card(word)]);
const throwing = many(30, word => [`src/api/load${word}.ts`, `export function load${word}() {\n    throw new ApiError('no');\n}\n`]);

function commit(cwd: string, files: Record<string, string>): void {
    for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
        fs.writeFileSync(path.join(cwd, file), text);
    }
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-qm', 'more');
}

const asked = (cwd: string) => openQuestions(cwd).filter(q => q.kind === 'habit');
const keys = (cwd: string) => asked(cwd).map(q => q.key);
const NAMES = 'code:component-file-name=PascalCase@.';
const ERRORS = 'code:thrown-errors=ApiError@.';

/** Answers the open question about a habit, once the look has put it. */
function answer(cwd: string, key: string, said: 'yes' | 'no'): string | undefined {
    for (let q = asked(cwd).find(o => o.key === key); ; q = asked(cwd).find(o => o.key === key)) {
        if (q) return answerQuestion(cwd, q.id, { answer: said, ...pat }).did;
        const other = asked(cwd)[0];
        if (!other) throw new Error(`nobody was asked about ${key}`);
        answerQuestion(cwd, other.id, { answer: 'no', ...pat });
    }
}

const told = (cwd: string, file: string, given?: Set<string>) => briefFile(cwd, file, { ...(given ? { given } : {}) }).items.filter(i => i.kind === 'habit');

describe('asking about habits', () => {
    it('puts three at most, the most useful first, each with its evidence; the next comes as one is answered', () => {
        const cwd = teamRepo({ ...cards(), ...throwing });
        lookForHabits(cwd);
        const [first, ...rest] = asked(cwd);
        expect(knownHabits(cwd).found.length).toBeGreaterThan(4);
        expect(rest).toHaveLength(2);
        expect(first).toMatchObject({ key: ERRORS, proposal: 'Throw `ApiError`, not a plain `Error`.', evidence: [expect.stringMatching(/^Does: src\/api\//), expect.stringMatching(/^Does: /), expect.stringMatching(/^Does: /)] });
        answerQuestion(cwd, first.id, { answer: 'no', ...pat });
        expect(keys(cwd)).toHaveLength(3);
        expect(keys(cwd)).not.toContain(ERRORS);
    });

    it('never asks again after a no, nor about the same way in a folder of that place', () => {
        const cwd = teamRepo(cards());
        lookForHabits(cwd);
        answer(cwd, NAMES, 'no');
        // The rest of the repository names them otherwise now: in `src/ui` alone it is still so.
        commit(cwd, many(40, word => [`lib/kit/${word.toLowerCase()}-card.tsx`, card(word)]));
        lookForHabits(cwd);
        expect(knownHabits(cwd).found.map(h => h.key)).toContain('code:component-file-name=PascalCase@src');
        expect(readLessons(cwd)).toEqual([]);
        while (asked(cwd).length) {
            expect(keys(cwd).filter(key => key.includes('PascalCase'))).toEqual([]);
            answerQuestion(cwd, asked(cwd)[0].id, { answer: 'no', ...pat });
        }
    });

    it('takes back a question whose habit is gone, and brings the counts of the others up to date', () => {
        const cwd = teamRepo(many(24, word => [`src/api/load${word}.ts`, `export function load${word}() {\n    throw new ApiError('no');\n}\n`]));
        lookForHabits(cwd);
        expect(keys(cwd)).toContain(ERRORS);
        commit(cwd, many(12, word => [`src/jobs/run${word}.ts`, `export function run${word}() {\n    throw new Error('no');\n}\n`]));
        lookForHabits(cwd);
        expect(keys(cwd)).not.toContain(ERRORS);
        expect(asked(cwd).find(q => q.key === 'code:module-file-name=camelCase@.')?.ask).toContain('36 of 36');
    });

    it('looks once a day, never in CI, and reads the code again only when ten files changed', () => {
        const cwd = teamRepo(cards());
        const now = Date.parse('2026-12-23T10:00:00Z');
        process.env.CI = 'true';
        try {
            expect(beginHabitsLook(cwd, now)).toBe(false);
        } finally {
            delete process.env.CI;
        }
        expect(beginHabitsLook(cwd, now)).toBe(true);
        expect(beginHabitsLook(cwd, now + 23 * HOUR)).toBe(false);
        expect(beginHabitsLook(cwd, now + 25 * HOUR)).toBe(true);
        lookForHabits(cwd);
        const { head } = knownHabits(cwd);
        commit(cwd, { 'src/ui/one.ts': 'export const one = 1;\n' });
        lookForHabits(cwd);
        expect(knownHabits(cwd).head).toBe(head);
        commit(cwd, many(10, word => [`docs/${word}.md`, 'text\n']));
        lookForHabits(cwd);
        expect(knownHabits(cwd).head).not.toBe(head);
        expect(beginHabitsLook(fs.mkdtempSync(path.join(path.dirname(cwd), 'no-git-')), now)).toBe(false);
    });
});

describe('a habit a person confirmed', () => {
    const confirmed = () => {
        const cwd = teamRepo(cards());
        lookForHabits(cwd);
        expect(answer(cwd, NAMES, 'yes')).toContain('Agents are told from now on');
        return cwd;
    };

    it('is told before a file it is for is written, in every worktree, once a session, and in the task\'s briefing', () => {
        const cwd = confirmed();
        const [item] = told(cwd, 'src/ui/NewCard.tsx');
        expect(item).toMatchObject({ text: 'Name new component files in PascalCase, like `BudgetinvoiceCard.tsx`.', cite: 'your team\'s habit, 24 of 24 files here' });
        expect(told(cwd, 'scripts/run.py')).toEqual([]);
        expect(told(cwd, 'src/ui/NewCard.tsx', new Set([item.id]))).toEqual([]);
        expect(briefFile(cwd, 'src/ui/NewCard.tsx', { lessons: 'off' }).items.filter(i => i.kind === 'habit')).toEqual([]);
        const other = path.join(path.dirname(cwd), `${path.basename(cwd)}-wt`);
        git(cwd, 'worktree', 'add', '-q', '-b', 'other', other);
        expect(told(other, 'src/ui/NewCard.tsx')).toHaveLength(1);
        expect(buildBriefing(cwd, { goal: 'add a refund card', files: ['src/ui/NewCard.tsx'] }).items.map(i => i.id)).toContain(item.id);
    });

    it('of a module to import instead of a package is told to every file but that module', () => {
        const cwd = teamRepo({ 'src/lib/http.ts': "import axios from 'axios';\nexport const http = axios.create({});\n", ...many(24, word => [`src/features/${word}.ts`, "import { http } from '../lib/http';\nexport const load = () => http.get('/');\n"]) });
        lookForHabits(cwd);
        answer(cwd, 'code:own-axios=src/lib/http.ts@.', 'yes');
        expect(told(cwd, 'src/features/new.ts').map(i => i.text)).toContain("Import `http` from `src/lib/http.ts`, the project's own, instead of the `axios` package.");
        expect(told(cwd, 'src/lib/http.ts')).toEqual([]);
    });

    it('is mentioned in a review, and nothing that judges, holds or checks a change is given it', () => {
        const cwd = confirmed();
        const diff = 'diff --git a/src/ui/new-card.tsx b/src/ui/new-card.tsx\n--- /dev/null\n+++ b/src/ui/new-card.tsx\n@@ -0,0 +1,1 @@\n+export function NewComponentFilesPascalCase() { return <b/>; }\n';
        expect(buildReviewTask(cwd, diff).lessons).toMatchObject([{ text: expect.stringContaining('PascalCase'), habit: true }]);
        expect(buildReviewTask(cwd, diff, {}, 'off').lessons).toEqual([]);
        expect(lessonsForDiff(cwd, diff, 'all', 5, 20)).toEqual([]);
        expect(proposeCompiledChecks(cwd)).toEqual([]);
        expect(exportLessons(cwd, path.join(cwd, 'out.json')).lessons).toBe(0);
        const [habit] = readLessons(cwd);
        decideLesson(cwd, habit.id, 'rejected', pat);
        expect(rejectedForDiff(cwd, diff)).toEqual([]);
        expect(told(cwd, 'src/ui/NewCard.tsx')).toEqual([]);
        // A review comment in the same words is its own point, never evidence for the habit.
        const point: ReviewLesson = { ...habit, id: 'ffffffffffff', habit: undefined, evidence: [{ kind: 'point', pr: 4, comment: 'c', author: 'lee' }] };
        expect(mergeLessons([habit], [point]).added).toBe(1);
    });

    it('holds while most files do it, is told no more once they do not, and again when they do', () => {
        const cwd = confirmed();
        commit(cwd, lowerCards(6)); // 24 of 30: no habit anyone would be asked about, still how the team works
        lookForHabits(cwd);
        expect(knownHabits(cwd).head).not.toBeUndefined();
        commit(cwd, many(10, word => [`docs/${word}.md`, 'text\n']));
        lookForHabits(cwd);
        expect(told(cwd, 'src/ui/NewCard.tsx')[0].cite).toContain('24 of 30 files');
        commit(cwd, lowerCards(20));
        lookForHabits(cwd);
        expect(told(cwd, 'src/ui/NewCard.tsx')).toEqual([]);
        expect(keys(cwd)).not.toContain(NAMES);
        commit(cwd, many(60, word => [`src/ui/more/${word}Panel.tsx`, card(word)]));
        lookForHabits(cwd);
        expect(told(cwd, 'src/ui/NewCard.tsx')).toHaveLength(1);
    });
});

describe('what people keep asking for', () => {
    const point = (id: string, pr: number, author: string, text: string): ReviewLesson => ({
        id, text, file: `src/ui/${author}/List.tsx`, symbols: [], state: 'candidate', createdAt: `2026-01-0${pr}`, updatedAt: '',
        evidence: [{ kind: 'point', pr, comment: `c${pr}`, author, text, postedAt: `2026-01-0${pr}T00:00:00Z` }],
    });
    const twice = () => {
        const cwd = teamRepo(cards());
        updateLessons(cwd, lessons => { lessons.push(point('a'.repeat(12), 4, 'dana', 'Use the design system `Button` here, not a raw button element'), point('b'.repeat(12), 9, 'lee', 'Use the design system `Button`, not the raw button element')); });
        lookForHabits(cwd);
        return cwd;
    };

    it('is asked about first, and a yes is told where it was asked for, citing the pull requests', () => {
        const cwd = twice();
        const [first] = asked(cwd);
        expect(first.evidence).toEqual(['#4, dana, src/ui/dana/List.tsx: "Use the design system `Button` here, not a raw button element"', expect.stringContaining('#9, lee')]);
        answerQuestion(cwd, first.id, { answer: 'yes', ...pat });
        expect(told(cwd, 'src/ui/orders/Row.tsx')).toMatchObject([{ text: 'Use the design system `Button` here, not a raw button element.', cite: 'your team\'s habit, asked for in PR #4, #9' }]);
        expect(told(cwd, 'src/api/orders.ts')).toEqual([]);
        lookForHabits(cwd);
        expect(asked(cwd).filter(q => q.key.startsWith('asked:'))).toEqual([]);
        expect(told(cwd, 'src/ui/orders/Row.tsx')).toHaveLength(1);
    });

    it('after a no is not asked again when an older request for the same turns up', () => {
        const cwd = twice();
        answerQuestion(cwd, asked(cwd)[0].id, { answer: 'no', ...pat });
        updateLessons(cwd, lessons => { lessons.push(point('c'.repeat(12), 2, 'kim', 'Please use the design system `Button`, not a raw button element')); });
        lookForHabits(cwd);
        expect(asked(cwd).filter(q => q.key.startsWith('asked:'))).toEqual([]);
    });
});
