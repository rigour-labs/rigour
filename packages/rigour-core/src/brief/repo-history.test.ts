import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coChanged, fileActivity, pastFixes, recentHistory, subjectMatches, type HistoryCommit } from './repo-history.js';

let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
/** One commit touching `files` (each gets a new line), with `subject`. */
const commit = (subject: string, files: string[]) => {
    for (const file of files) {
        fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
        fs.appendFileSync(path.join(repo, file), `${subject}\n`);
    }
    git('add', '-A');
    git('commit', '-qm', subject);
};
const c = (hash: string, subject: string, files: string[]): HistoryCommit => ({ hash, time: 0, subject, files });

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-history-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('the repository history a briefing reads', () => {
    it('reads the last commits, newest first, each with its subject and files, at most `max`; none outside git or before a commit', () => {
        expect(recentHistory(repo)).toEqual([]);
        commit('feat: add the parser', ['src/parse.ts']);
        commit('fix(parse): keep the last token', ['src/parse.ts', 'src/parse.test.ts']);
        const history = recentHistory(repo);
        expect(history.map(h => [h.subject, h.files])).toEqual([
            ['fix(parse): keep the last token', ['src/parse.test.ts', 'src/parse.ts']],
            ['feat: add the parser', ['src/parse.ts']],
        ]);
        expect(history[0].hash).toMatch(/^[0-9a-f]{7,}$/);
        expect(history[0].time).toBeGreaterThan(0);
        expect(recentHistory(repo, 1)).toHaveLength(1);
        expect(recentHistory(os.tmpdir())).toEqual([]);
    });

    it('ranks the files tied to a file above the ones that change with everything, and leaves sweeps out', () => {
        const history = [
            c('a1', 'feat: parse', ['src/parse.ts', 'src/parse.test.ts', 'pnpm-lock.yaml']),
            c('a2', 'fix: parse', ['src/parse.ts', 'src/parse.test.ts', 'pnpm-lock.yaml']),
            c('a3', 'feat: parse more', ['src/parse.ts', 'pnpm-lock.yaml']),
            c('a4', 'chore: bump', ['pnpm-lock.yaml', 'package.json']),
            c('a5', 'chore: bump', ['pnpm-lock.yaml']),
            c('a6', 'chore: bump', ['pnpm-lock.yaml']),
            c('a7', 'once', ['src/parse.ts', 'src/once.ts']),
            c('a8', 'style: format everything', ['src/parse.ts', ...Array.from({ length: 60 }, (_, i) => `src/f${i}.ts`)]),
        ];
        const { partners, of } = coChanged(history, ['src/parse.ts'], () => true);
        expect(of).toBe(4); // the formatting sweep is not a sign of what goes together
        expect(partners).toEqual([{ file: 'src/parse.test.ts', together: 2 }, { file: 'pnpm-lock.yaml', together: 3 }]); // src/once.ts: once only
        expect(coChanged(history, ['src/parse.ts'], f => f !== 'src/parse.test.ts').partners.map(p => p.file)).toEqual(['pnpm-lock.yaml']); // deleted since
        expect(fileActivity(history).get('pnpm-lock.yaml')).toBe(6);
    });

    it("gives the newest fixes and reverts on the task's files, its first file's first, never a dependency bump; else its folder's", () => {
        const history = [
            c('b1', 'fix(deps): update rolldown', ['src/parse.ts', 'package.json']),
            c('b2', 'fix: lexer keeps tabs', ['src/lex.ts']),
            c('b3', 'test: update fixtures', ['src/parse.ts']),
            c('b4', 'Revert "feat: faster parse"', ['src/parse.ts']),
            c('b5', 'fix(parse): keep the last token', ['src/parse.ts']),
            c('b6', 'fixes #12: lexer unicode', ['src/lex.ts']),
        ];
        expect(pastFixes(history, ['src/parse.ts', 'src/lex.ts']).fixes.map(f => f.hash)).toEqual(['b4', 'b5', 'b2']);
        expect(pastFixes(history, ['src/parse.ts'], 1).fixes.map(f => f.hash)).toEqual(['b4']);
        expect(pastFixes(history, ['src/new.ts'])).toEqual({ fixes: [history[1], history[3], history[4]], near: ['src'] });
        expect(pastFixes(history, ['README.md'])).toEqual({ fixes: [] });
    });

    it("counts, for each file, the commits whose subject shares the goal's words", () => {
        const history = [c('c1', 'fix(css): sourcemaps for url imports', ['css.ts', 'css.test.ts']), c('c2', 'feat: server restart', ['server.ts']), c('c3', 'docs: map the theme', ['theme.md'])];
        // "sourcemaps" says "sourcemap"; a short word in a subject ("map") is not taken for a longer goal word.
        expect([...subjectMatches(history, ['css', 'sourcemap'])]).toEqual([['css.ts', 2], ['css.test.ts', 2]]);
        expect(subjectMatches(history, []).size).toBe(0);
    });
});
