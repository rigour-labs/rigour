import { describe, expect, it } from 'vitest';
import { planDiff, roundSize, sizeNotice } from './plan-diff.js';
import { approved, repoWith } from './test-helpers.test-support.js';

/** Whole repositories, merged and rebased: a slow runner passes the default. */
const LONG = 30_000;
const PLAN = '1. Change `src/a.ts`\n2. Change `src/b.ts`';
const FILES = { 'src/a.ts': 'one\ntwo\nthree\n', 'src/b.ts': 'b\n', 'src/c.ts': 'c\n' };
const lines = (n: number, word = 'x') => Array.from({ length: n }, (_, i) => `${word}${i}`).join('\n') + '\n';

describe('what the work changed since the plan was approved', () => {
    it('is what came after it, committed or not, not what was there uncommitted before', () => {
        const repo = repoWith(FILES);
        repo.write('src/c.ts', 'c\nbefore\n');
        repo.write('notes.txt', 'mine\n');
        const here = approved(repo, PLAN);
        repo.write('src/a.ts', 'one\nTWO\nthree\n');
        repo.git('commit', '-qm', 'a', 'src/a.ts');
        repo.write('src/new.ts', 'new\n');
        repo.git('rm', '-q', 'src/b.ts');
        expect(repo.git('stash', 'list')).toBe('');
        const diff = planDiff(here)!;
        expect(diff.files.sort()).toEqual(['src/a.ts', 'src/b.ts', 'src/new.ts']);
        expect(diff.added.map(at => at.text)).toEqual(['TWO', 'new']);
        expect(diff.removed).toEqual({ 'src/a.ts': ['two'], 'src/b.ts': ['b'] });
    }, LONG);

    it('leaves out what a merge or a rebase brought in from the main branch, in the same file too', () => {
        for (const how of [['merge', '-q', '-m', 'm', 'main'], ['rebase', '-q', 'main']]) {
            const repo = repoWith(FILES);
            const here = approved(repo, PLAN);
            repo.write('src/a.ts', 'one\ntwo\nthree\nours\n');
            repo.git('commit', '-qam', 'ours');
            repo.git('switch', '-q', 'main');
            repo.write('src/a.ts', 'theirs\none\ntwo\nthree\n');
            repo.write('src/c.ts', 'theirs\n');
            repo.git('commit', '-qam', 'theirs');
            repo.git('switch', '-q', 'feat/sync');
            repo.git(...how);
            const diff = planDiff(here)!;
            expect([diff.files, diff.added.map(at => at.text)], how[0]).toEqual([['src/a.ts'], ['ours']]);
            expect(roundSize(here)!.files, how[0]).toBe(1);
        }
    }, LONG);
});

describe('how big the round is', () => {
    it('counts no tests, lockfiles or generated files, and starts again at each push', () => {
        const repo = repoWith(FILES);
        const here = approved(repo, PLAN);
        repo.write('src/b.ts', lines(50));
        repo.write('src/b.test.ts', lines(500));
        repo.write('pnpm-lock.yaml', lines(500));
        repo.write('src/api.gen.ts', lines(500));
        repo.write('src/new.ts', lines(10));
        expect(roundSize(here)).toMatchObject({ lines: 61, files: 2 });
        repo.git('add', '-A');
        repo.git('commit', '-qm', 'round one');
        repo.git('update-ref', 'refs/remotes/origin/feat/sync', 'HEAD');
        repo.write('src/a.ts', 'one\n');
        expect(roundSize(here)).toMatchObject({ lines: 2, files: 1, from: repo.git('rev-parse', 'HEAD') });
    }, LONG);

    it('is said past the mark, at each doubling, and once each', () => {
        const { plan } = approved(repoWith(FILES), PLAN);
        const at = (n: number, files = 1) => sizeNotice(plan, { from: 'x', lines: n, files })?.level;
        expect([at(400), at(401), at(799), at(801), at(10, 11)]).toEqual([undefined, 1, 1, 2, 1]);
        plan.sizeSaid = { from: 'x', level: 1 };
        expect([at(700), at(900)]).toEqual([undefined, 2]);
        plan.sizeSaid = { from: 'earlier push', level: 4 };
        expect(at(500)).toBe(1);
    });
});
