import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildFileBriefing, fileBriefingText } from '../brief/briefing.js';
import { reachNamed, reachesFile } from './lesson-reach.js';
import { decideLesson, matchLessons, readLessons, scopeLesson, updateLessons, type ReviewLesson } from './lessons.js';
import { seedLessons } from './seed-lessons.test-support.js';

const REPO_STANDARDS = 10; // the cap lessons.ts serves
import { describeLesson, lessonsForDiff, lessonView } from './team-lessons.js';

const lesson = (id: string, file: string, text: string, prs: number[], extra: Partial<ReviewLesson> = {}): ReviewLesson => ({
    id, text, file, symbols: ['loadOrders', 'status'], state: 'verified', createdAt: '', updatedAt: '',
    evidence: prs.map(pr => ({ kind: 'point' as const, pr, comment: `${id}-${pr}`, author: 'senior-reviewer' })), ...extra,
});
// A new file no lesson was learned on, with no word or symbol in common with any of them.
const newFile = { files: ['src/reports.ts'], symbols: new Set(['weeklyReport', 'renderTotals']) };

describe('how far a lesson reaches', () => {
    it('does not apply a retry correction to an unrelated discount change in the same file', () => {
        const retry = lesson('retry', 'src/orders.ts', 'Reuse the idempotency key on retries.', [2], { symbols: ['idempotencyKey', 'retryOrder'] });
        const match = (name: string) => matchLessons([retry], { files: [retry.file], symbols: new Set([name]) });
        expect(match('oldDiscount')).toEqual([]);
        expect(match('cancelOrder')).toEqual([]);
        const other = 'src/other.ts';
        const symbols = new Set(retry.symbols);
        expect(matchLessons([retry], { files: [retry.file, other], symbols, byFile: new Map([[retry.file, new Set(['cancelOrder'])], [other, symbols]]) })).toEqual([]);
        for (const promotedBy of ['person', 'correction'] as const) {
            expect(matchLessons([{ ...retry, promotedBy }], { files: [other], symbols })).toEqual([]);
        }
        expect(match('retryOrder')).toEqual([retry]);
    });

    it('a lesson a person made a repository standard reaches every change; one left on its file does not', () => {
        const scan = lesson('scan', 'src/orders.ts', 'Filter in the query, not after a full read.', [1, 6], { scope: 'repo' });
        const echo = lesson('echo', 'src/inventory.ts', 'Do not echo identifiers from config objects into logs.', [2]);
        expect(matchLessons([scan, echo], newFile).map(l => l.id)).toEqual(['scan']);
        expect(describeLesson(lessonView(scan))).toBe('team standard (learned on src/orders.ts): Filter in the query, not after a full read. (acted on in PR #1, #6)');
    });

    it('serves at most ten repository standards, the most-raised first, and only lessons', () => {
        const many = Array.from({ length: REPO_STANDARDS + 2 }, (_, i) => lesson(`r${i}`, `src/m${i}.ts`, `Rule number ${i} for the team.`, Array.from({ length: i + 1 }, (_, n) => n + 1), { scope: 'repo' }));
        const served = matchLessons(many, newFile).map(l => l.id);
        expect(served).toEqual(Array.from({ length: REPO_STANDARDS }, (_, i) => `r${REPO_STANDARDS + 1 - i}`));
        const candidate = lesson('cand', 'src/a.ts', 'Not yet a lesson.', [1], { scope: 'repo', state: 'candidate' });
        expect(matchLessons([candidate], newFile)).toEqual([]);
        expect(matchLessons([candidate], newFile, { includeCandidates: true }).map(l => l.id)).toEqual(['cand']);
    });

    it('a lesson widened to its folder reaches every change in that folder, and no other', () => {
        const folder = lesson('fold', 'src/orders.ts', 'Bound both ends of the window.', [3], { scope: 'folder' });
        expect(matchLessons([folder], newFile).map(l => l.id)).toEqual(['fold']);
        expect(matchLessons([folder], { files: ['lib/reports.ts'], symbols: new Set() })).toEqual([]);
        expect(describeLesson({ ...lessonView(folder), prs: [] })).toBe('src/ (every file): Bound both ends of the window.');
    });
});

describe('a person scoping a lesson', () => {
    let repo: string;
    beforeEach(() => { repo = fs.mkdtempSync(path.join(os.tmpdir(), 'lesson-scope-')); });
    afterEach(() => { fs.rmSync(repo, { recursive: true, force: true }); });

    it('is recorded with who and why, can be taken back to the file, and one learned on no file has no folder of its own', () => {
        seedLessons(repo, [lesson('scan', 'src/orders.ts', 'Filter in the query.', [1]), lesson('std', '', 'Bound every window.', [2])]);
        expect(scopeLesson(repo, 'scan', 'repo', 'lead@team.example', 'the reviewer raises it everywhere')?.scope).toBe('repo');
        expect(readLessons(repo)[0].evidence.at(-1)).toMatchObject({ kind: 'scoped', author: 'lead@team.example', detail: 'repo: the reviewer raises it everywhere' });
        expect(readLessons(repo)[0].state).toBe('verified'); // a scope says nothing about whether it is right
        expect(scopeLesson(repo, 'scan', 'file', 'lead@team.example')?.scope).toBeUndefined();
        expect(() => scopeLesson(repo, 'std', 'folder', 'lead@team.example')).toThrow('it has no folder: name one (src/orders), or a glob');
        expect(scopeLesson(repo, 'missing', 'repo', 'lead@team.example')).toBeUndefined();
    });

    it('gives a lesson with no file the folder or glob they name: every change there gets it, whatever its words, and no other does', () => {
        for (const dir of ['src/orders/jobs', 'src/users', 'src/[id]']) fs.mkdirSync(path.join(repo, dir), { recursive: true });
        seedLessons(repo, [lesson('std', '', 'Bound every retry window at both ends.', [2])]);
        const about = { files: ['src/users/retry-window.ts'], symbols: new Set(['boundRetryWindow']) };
        expect(matchLessons(readLessons(repo), about).map(l => l.id)).toEqual(['std']); // by its words, before anyone says where
        const to = (named: string) => scopeLesson(repo, 'std', reachNamed(repo, named), 'lead@team.example', 'jobs only');
        const reached = (...files: string[]) => files.filter(f => matchLessons(readLessons(repo), { files: [f], symbols: new Set() }).length > 0);
        expect(to('src/orders/')).toMatchObject({ scope: 'folder', state: 'verified' });
        expect(readLessons(repo)[0].evidence.at(-1)).toMatchObject({ kind: 'scoped', author: 'lead@team.example', detail: 'folder: jobs only', files: 'src/orders/**' });
        expect(matchLessons(readLessons(repo), about)).toEqual([]);
        expect(reached('src/orders/save.ts', 'src/orders/jobs/run.py', 'src/orders.ts', 'src/ordersold/a.ts')).toEqual(['src/orders/save.ts', 'src/orders/jobs/run.py']);
        expect(fileBriefingText(buildFileBriefing(repo, 'src/orders/new.ts'))).toContain('1. src/orders/**: Bound every retry window at both ends. (learned in PR #2)');
        expect(buildFileBriefing(repo, 'src/users/new.ts').items).toEqual([]);
        to('src/orders/**/*.ts');
        expect(reached('src/orders/save.ts', 'src/orders/jobs/run.ts', 'src/orders/jobs/run.py')).toEqual(['src/orders/save.ts', 'src/orders/jobs/run.ts']);
        to('**/*.sql');
        expect(reached('db/one.sql', 'src/orders/save.ts')).toEqual(['db/one.sql']);
        to('src/[id]');
        expect(reached('src/[id]/page.ts', 'src/i/page.ts')).toEqual(['src/[id]/page.ts']);
        scopeLesson(repo, 'std', 'file', 'lead@team.example');
        expect(matchLessons(readLessons(repo), about).map(l => l.id)).toEqual(['std']); // by its words again
    });

    it('narrows a lesson learned on a file to the files they name, that file included only when it is one of them', () => {
        fs.mkdirSync(path.join(repo, 'src/jobs'), { recursive: true });
        seedLessons(repo, [lesson('scan', 'src/orders.ts', 'Filter in the query.', [1])]);
        const scoped = scopeLesson(repo, 'scan', reachNamed(repo, 'src/jobs'), 'lead@team.example')!;
        expect(['src/orders.ts', 'src/jobs/nightly.ts'].map(f => reachesFile(scoped, f))).toEqual([false, true]);
        expect(matchLessons([scoped], { files: ['src/orders.ts'], symbols: new Set(['loadOrders', 'orderStatus']) })).toEqual([]);
    });

    it('refuses what is no folder or glob of one here, saying what is', () => {
        fs.mkdirSync(path.join(repo, 'src'));
        fs.writeFileSync(path.join(repo, 'src/orders.ts'), '');
        for (const to of ['src/ordres', '../other', '/tmp', 'src/orders.ts', 'src/*/api/**', '.', '**', '', undefined]) {
            expect(() => reachNamed(repo, to)).toThrow('file, folder or repo, or a folder or glob of this repository, like src/orders');
        }
    });

    it('counts only as the person decided it: files an agent writes over theirs are not followed', () => {
        execFileSync('git', ['-C', repo, 'init', '-q']);
        fs.mkdirSync(path.join(repo, 'src/orders'), { recursive: true });
        seedLessons(repo, [lesson('std', '', 'Bound every retry window at both ends.', [2])]);
        decideLesson(repo, 'std', 'accepted', 'lead@team.example');
        scopeLesson(repo, 'std', reachNamed(repo, 'src/orders'), 'lead@team.example');
        const reaches = (file: string) => reachesFile(readLessons(repo)[0], file);
        expect([reaches('src/orders/a.ts'), reaches('src/users/a.ts')]).toEqual([true, false]);
        updateLessons(repo, stored => { stored[0].evidence.at(-1)!.files = '**/*.ts'; });
        expect([reaches('src/orders/a.ts'), reaches('src/users/a.ts')]).toEqual([false, false]);
        expect(readLessons(repo)[0].state).toBe('verified'); // the rest of what they decided holds
    });

    it("reaches the brief on a new file's first edit and the judge's lessons for a change to it", () => {
        seedLessons(repo, [lesson('scan', 'src/orders.ts', 'Filter in the query, not after a full read.', [1, 6], { scope: 'repo' }), lesson('echo', 'src/inventory.ts', 'Pick the fields you log.', [2])]);
        expect(fileBriefingText(buildFileBriefing(repo, 'src/reports.ts'))).toBe([
            'Rigour, before you edit src/reports.ts: what this team asks of this file.',
            '1. team standard (learned on src/orders.ts): Filter in the query, not after a full read. (learned in PR #1, #6)',
        ].join('\n'));
        const diff = 'diff --git a/src/reports.ts b/src/reports.ts\n--- /dev/null\n+++ b/src/reports.ts\n@@ -0,0 +1 @@\n+export const weeklyReport = 1;\n';
        expect(lessonsForDiff(repo, diff, 'verified', 15, 30, 3).map(l => l.id)).toEqual(['scan']);
    });
});
