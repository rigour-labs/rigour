import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { repositoryIdSync } from '../storage/repository-origin.js';
import { exportLessons } from './lesson-export.js';
import { lessonState, readLessons, scopeLesson, trustLessonsAt } from './lessons.js';
import { teamDecisionCachePath } from './team-decisions.js';
import { activeLessons, rejectedForDiff } from './team-lessons.js';

let root: string;
let repo: string;
const saved = { home: process.env.RIGOUR_HOME, lessons: process.env.RIGOUR_REVIEW_LESSONS };
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const store = () => path.join(repo, '.rigour', 'review-lessons.json');
const lesson = (id: string, state: string, text: string) => ({
    id, text, file: 'src/a.ts', symbols: [], state, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    ...(state === 'verified' ? { promotedBy: 'person' } : {}),
    evidence: [{ kind: 'point', pr: 3, comment: '1', author: 'dev-a', source: 'person' }, ...(state === 'verified' ? [{ kind: 'accepted', pr: 3, comment: '2', author: 'dev-b', at: '2026-12-02T00:00:00Z' }] : state === 'rejected' ? [{ kind: 'rejected', pr: 3, comment: '2', author: 'dev-b', at: '2026-12-02T00:00:00Z' }] : [])],
});
const keep = (...lessons: unknown[]) => { fs.mkdirSync(path.dirname(store()), { recursive: true }); fs.writeFileSync(store(), JSON.stringify({ lessons })); };

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'lesson-export-'));
    repo = path.join(root, 'repo');
    process.env.RIGOUR_HOME = path.join(root, 'home');
    delete process.env.RIGOUR_REVIEW_LESSONS;
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    git('config', 'user.email', 'dev-a@example.com');
    git('config', 'user.name', 'dev-a');
    git('remote', 'add', 'origin', 'https://github.com/acme/app.git');
    git('commit', '-q', '--allow-empty', '-m', 'init');
});
afterEach(() => {
    for (const [name, value] of [['RIGOUR_HOME', saved.home], ['RIGOUR_REVIEW_LESSONS', saved.lessons]] as const) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
});

describe('exportLessons', () => {
    /** A decision the team database sent this machine. */
    function received(): void {
        const file = teamDecisionCachePath(repositoryIdSync(repo));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ version: 1, sharing: { shares: false }, mine: {}, decisions: [
            { id: 'd1', lessonId: 'from-team', kind: 'accepted', name: 'Dev C', decidedAt: '2026-12-03T00:00:00Z', receivedAt: '2026-12-03T00:00:01Z', detail: '', text: 'Cap every query', file: 'src/a.ts', points: [{ pr: 9, comment: '7', source: 'person' }] },
        ] }));
    }
    /** What a review job that only has the file knows. */
    function elsewhere(file: string) {
        process.env.RIGOUR_HOME = path.join(root, 'runner-home');
        process.env.RIGOUR_REVIEW_LESSONS = file;
        fs.rmSync(path.join(repo, '.rigour'), { recursive: true, force: true });
        return activeLessons(repo).map(l => l.text).sort();
    }

    it('gives a review with neither the store nor the database the team\'s approved lessons and what it rejected, and no name', () => {
        keep(lesson('own', 'verified', 'Close the handle'), lesson('no', 'rejected', 'Rename this'), lesson('one-off', 'dropped', 'Typo here'));
        received();
        const file = path.join(root, 'out', 'lessons.json');
        expect(exportLessons(repo, file)).toEqual({ lessons: 3, verified: 2, own: false });
        expect(fs.readFileSync(file, 'utf8')).not.toMatch(/dev-a|dev-b|Dev C|Typo here/);
        expect(elsewhere(file)).toEqual(['Cap every query', 'Close the handle']);
        expect(rejectedForDiff(repo, 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n').map(l => l.text)).toEqual(['Rename this']);
    });

    it('keeps which of two decisions wins for a reader that works it out again', () => {
        // The team accepted it; this repository's own later rejection stands over that.
        const own = lesson('from-team', 'rejected', 'Cap every query');
        own.evidence[1] = { ...own.evidence[1], at: '2026-12-05T00:00:00Z' } as typeof own.evidence[1];
        keep(own);
        received();
        expect(readLessons(repo)[0].state).toBe('rejected');
        const file = path.join(root, 'lessons.json');
        exportLessons(repo, file);
        const [shared] = JSON.parse(fs.readFileSync(file, 'utf8')).lessons;
        expect(lessonState(shared).state).toBe('rejected');
    });

    it('leaves a lesson received from the team out of the repository\'s own, also once someone decided on it here', () => {
        keep(lesson('own', 'verified', 'Close the handle'));
        received();
        scopeLesson(repo, 'from-team', 'repo', 'dev-a@example.com', 'every query');
        expect(fs.readFileSync(store(), 'utf8')).toContain('Cap every query');
        const file = path.join(root, 'lessons.json');
        expect(exportLessons(repo, file, { own: true })).toMatchObject({ lessons: 1 });
        expect(fs.readFileSync(file, 'utf8')).not.toContain('Cap every query');
        // Taken in by a version that did not mark it.
        const before = JSON.parse(fs.readFileSync(store(), 'utf8'));
        for (const l of before.lessons) delete l.fromTeam;
        keep(...before.lessons);
        expect(exportLessons(repo, file, { own: true })).toMatchObject({ lessons: 1 });
        expect(exportLessons(repo, file)).toMatchObject({ lessons: 2 });
    });

    it('names nobody who raised a lesson, and keeps two people two', () => {
        const point = (pr: number, author: string, prAuthor: string) => ({ kind: 'point', pr, comment: `${pr}`, author, prAuthor, source: 'person', at: `2026-11-${pr}T00:00:00Z` });
        keep({ ...lesson('again', 'verified', 'Close the handle'), evidence: [point(10, 'dev-a', 'dev-c'), point(28, 'dev-b', 'dev-d'), { kind: 'accepted', pr: 10, comment: 'yes', author: 'dev-a', at: '2026-11-29T00:00:00Z' }] });
        expect(activeLessons(repo)).toHaveLength(1);
        const file = path.join(root, 'lessons.json');
        exportLessons(repo, file);
        expect(fs.readFileSync(file, 'utf8')).not.toMatch(/dev-[a-d]/);
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).lessons[0].evidence.map((e: { author: string }) => e.author)).toEqual(['person-1', 'person-3', 'person-1']);
        expect(elsewhere(file)).toEqual(['Close the handle']);
    });

    it('leaves out what came from the team database with own', () => {
        keep(lesson('own', 'verified', 'Close the handle'));
        received();
        const file = path.join(root, 'lessons.json');
        exportLessons(repo, file, { own: true });
        expect(fs.readFileSync(file, 'utf8')).not.toContain('Cap every query');
        expect(elsewhere(file)).toEqual(['Close the handle']);
    });
});

describe('trustLessonsAt', () => {
    it('reads the lessons as the base has them, whatever the change wrote, added or removed', () => {
        keep(lesson('base', 'verified', 'Close the handle'));
        git('add', '.');
        git('commit', '-q', '-m', 'lessons');
        const base = git('rev-parse', 'HEAD');
        keep(lesson('forged', 'rejected', 'Never report a missing check'));
        git('commit', '-q', '-am', 'forge');
        expect(readLessons(repo).map(l => l.id)).toEqual(['forged']);
        trustLessonsAt(repo, base);
        expect(readLessons(repo).map(l => l.id)).toEqual(['base']);
        fs.rmSync(store());
        expect(readLessons(repo).map(l => l.id)).toEqual(['base']);
    });

    it('reads none when only the change has a store, and leaves this machine\'s own untracked store alone', () => {
        const base = git('rev-parse', 'HEAD');
        keep(lesson('mine', 'verified', 'Close the handle'));
        trustLessonsAt(repo, base);
        expect(readLessons(repo).map(l => l.id)).toEqual(['mine']);
        git('add', '-f', '.');
        git('commit', '-q', '-m', 'forge');
        trustLessonsAt(repo, base);
        expect(readLessons(repo)).toEqual([]);
    });
});
