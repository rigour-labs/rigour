/** What the team learned is known in every worktree: one copy where nobody committed it, git's where the team did. */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { savedNotes } from '../memory/store.js';
import { decideCompiledCheck, readCompiledChecks } from '../review-learning/compiled-lessons.js';
import { decideLesson, lessonsPath, readLessons, updateLessons, type ReviewLesson } from '../review-learning/lessons.js';
import { readPrOutcomes } from '../outcomes/outcome.js';
import { readOutcomes, recordOutcome } from '../review/check-outcomes.js';
import { dismissedKeys, dismissFinding } from '../review/quiet.js';
import { readReviewDismissals } from '../review/reviewer/context.js';
import { countedOverrides, RULE_OVERRIDES } from '../rules/rule-overrides.js';
import { loadLearnedRules } from '../semantic/learn/store.js';
import { sharedFile } from './shared-files.js';

let root: string;
let repo: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const put = (dir: string, name: string, value: unknown) => {
    const file = path.join(dir, '.rigour', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
};
const lesson = (id: string, more: Partial<ReviewLesson> = {}): ReviewLesson => ({
    id, text: `Lesson ${id}: validate \`parseAmount\` before it is stored.`, file: 'src/pay.ts', symbols: ['parseAmount'], state: 'candidate',
    evidence: [{ kind: 'point', pr: 7, comment: `c-${id}`, author: 'pat', source: 'person' }], createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', ...more,
});
const worktree = (from: string, name: string) => {
    const dir = path.join(root, name);
    git(from, 'worktree', 'add', '-q', '-b', name, dir);
    return dir;
};
const KEY = '0123456789abcdef';

beforeEach(() => {
    vi.stubEnv('CI', 'true'); // the files as they are: whose decisions count is person/counted.test.ts's
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'shared-files-')));
    repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    for (const [key, value] of [['user.email', 't@example.com'], ['user.name', 't'], ['commit.gpgsign', 'false']]) git(repo, 'config', key, value);
    fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1;\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'base');
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('files of .rigour/ nobody committed', () => {
    it('are one for the repository: what is learned or decided in a worktree is known in the main checkout and in the next worktree', () => {
        const [one, two] = [worktree(repo, 'one'), worktree(repo, 'two')];
        updateLessons(one, lessons => { lessons.push(lesson('l1')); });
        decideLesson(one, 'l1', 'accepted', 'pat');
        dismissFinding(one, KEY, 'the caller checks it');
        recordOutcome(two, 'ast: Too long', 'fixed');
        recordOutcome(one, 'ast: Too long', 'dismissed');
        for (const cwd of [repo, one, two]) {
            expect(readLessons(cwd).map(l => [l.id, l.state])).toEqual([['l1', 'verified']]);
            expect(dismissedKeys(cwd).has(KEY)).toBe(true);
            expect(readOutcomes(cwd)).toEqual({ 'ast: Too long': { fixed: 1, dismissed: 1 } });
        }
        expect(fs.existsSync(path.join(one, '.rigour'))).toBe(false);
        for (const cwd of [repo, one, two]) expect(git(cwd, 'status', '--porcelain')).toBe('');
    });

    it('are read from the main checkout by every reader of them', () => {
        const linked = worktree(repo, 'linked');
        put(repo, 'dismissed-review-items.json', { entries: [{ id: 'r1', issue: 'x', class: 'bug', reason: 'no', at: '2026-12-01' }] });
        put(repo, 'compiled-checks.json', { version: 1, checks: [{ id: 'c1', lessonId: 'l1', state: 'proposed' }] });
        put(repo, 'outcomes.json', { version: 1, outcomes: { abc: { pr: 3 } } });
        const rule = { version: 1 };
        put(repo, 'rules/broken.json', rule);
        expect(readReviewDismissals(linked).map(d => d.id)).toEqual(['r1']);
        expect(readCompiledChecks(linked).map(c => c.id)).toEqual(['c1']);
        expect(Object.keys(readPrOutcomes(linked).outcomes)).toEqual(['abc']);
        expect(sharedFile(linked, path.join('.rigour', 'rules'))).toBe(path.join(repo, '.rigour', 'rules'));
        expect(() => loadLearnedRules(linked)).not.toThrow();
        expect(() => decideCompiledCheck(linked, 'c1', 'active', 'pat')).toThrow('no longer qualifies');
    });

    it('in a bare repository, which has no main checkout, are in the git directory its worktrees share; a submodule keeps its own', () => {
        const bare = path.join(root, 'bare.git');
        execFileSync('git', ['clone', '-q', '--bare', repo, bare]);
        const [one, two] = ['b1', 'b2'].map(name => { git(bare, 'worktree', 'add', '-q', '-b', name, path.join(root, name)); return path.join(root, name); });
        dismissFinding(one, KEY, 'the caller checks it');
        expect(dismissedKeys(two).has(KEY)).toBe(true);
        expect(lessonsPath(two)).toBe(path.join(bare, 'rigour', 'shared', 'review-lessons.json'));

        git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', bare, 'lib');
        const lib = path.join(repo, 'lib');
        dismissFinding(lib, 'fedcba9876543210', 'fine here');
        expect(dismissedKeys(repo).size).toBe(0);
        git(lib, 'worktree', 'add', '-q', '-b', 'libside', path.join(root, 'libside'));
        expect([...dismissedKeys(path.join(root, 'libside'))]).toEqual(['fedcba9876543210']);
        expect(lessonsPath(path.join(root, 'libside'))).toBe(path.join(lib, '.rigour', 'review-lessons.json'));
    });

    it('a folder Rigour runs in keeps its own, the same in every worktree', () => {
        fs.mkdirSync(path.join(repo, 'packages', 'web'), { recursive: true });
        fs.writeFileSync(path.join(repo, 'packages', 'web', 'b.ts'), 'export const b = 1;\n');
        git(repo, 'add', '-A');
        git(repo, 'commit', '-qm', 'web');
        const linked = worktree(repo, 'linked');
        dismissFinding(path.join(linked, 'packages', 'web'), KEY, 'the caller checks it');
        expect(dismissedKeys(path.join(repo, 'packages', 'web')).has(KEY)).toBe(true);
        expect(dismissedKeys(repo).has(KEY)).toBe(false);
    });
});

describe('files of .rigour/ a team commits', () => {
    it('stay the worktree\'s own once git tracks them, here or in the main checkout', () => {
        put(repo, 'dismissed.json', { version: 1, entries: [] });
        git(repo, 'add', '-f', '.rigour/dismissed.json');
        const before = worktree(repo, 'before');
        git(repo, 'commit', '-qm', 'share dismissals');
        const linked = worktree(repo, 'linked');
        dismissFinding(linked, KEY, 'the caller checks it');
        expect(dismissedKeys(linked).has(KEY)).toBe(true);
        expect(dismissedKeys(repo).size).toBe(0);
        expect(git(linked, 'status', '--porcelain')).toBe('M .rigour/dismissed.json');
        // A branch from before the file was committed gets it from git, and never writes into another checkout's tracked file.
        dismissFinding(before, KEY, 'the caller checks it');
        expect(git(repo, 'status', '--porcelain')).toBe('');
        expect(fs.existsSync(path.join(before, '.rigour', 'dismissed.json'))).toBe(true);
    });

    it('in a team setup are written where they will be committed; what .gitignore leaves out is one for all worktrees', () => {
        fs.writeFileSync(path.join(repo, '.gitignore'), '.rigour/*\n!.rigour/dismissed.json\n!.rigour/rule-overrides.json\n');
        git(repo, 'add', '-A');
        git(repo, 'commit', '-qm', 'team setup');
        const linked = worktree(repo, 'linked');
        dismissFinding(linked, KEY, 'the caller checks it');
        expect(git(linked, 'status', '--porcelain', '--untracked-files=all')).toBe('?? .rigour/dismissed.json');
        expect(sharedFile(linked, RULE_OVERRIDES)).toBe(path.join(linked, RULE_OVERRIDES));
        expect(countedOverrides(linked).size).toBe(0);
        updateLessons(linked, lessons => { lessons.push(lesson('l1')); });
        expect(readLessons(repo).map(l => l.id)).toEqual(['l1']);
        expect(git(repo, 'status', '--porcelain', '--untracked-files=all')).toBe('');
    });

    it('a backtest\'s worktree knows only what its commit holds', () => {
        put(repo, 'dismissed.json', { version: 1, entries: [{ key: KEY, reason: 'x', at: '2026-12-01' }] });
        const replay = path.join(repo, '.git', 'rigour-backtest', 'checkout');
        git(repo, 'worktree', 'add', '-q', '--detach', replay);
        expect(dismissedKeys(replay).size).toBe(0);
        expect(dismissedKeys(worktree(repo, 'linked')).size).toBe(1);
    });
});

describe('what an earlier version kept per worktree', () => {
    it('is taken into the one copy from any checkout: the newer of two, every piece of evidence, counts added up, and the old files left as they were', () => {
        const [one, two] = [worktree(repo, 'one'), worktree(repo, 'two')];
        put(repo, 'review-lessons.json', { version: 1, lessons: [lesson('same', { text: 'newer words', updatedAt: '2026-12-02T00:00:00.000Z', evidence: [{ kind: 'point', pr: 9, comment: 'c9', author: 'kim', at: '2026-12-02T00:00:00.000Z' }] })] });
        put(one, 'review-lessons.json', { version: 1, lessons: [
            lesson('mine'),
            lesson('same', { state: 'verified', promotedBy: 'accepted' as never, evidence: [{ kind: 'accepted', pr: 7, comment: 'd1', author: 'pat', at: '2026-11-05T00:00:00.000Z' }] }),
        ] });
        put(one, 'dismissed.json', { version: 1, entries: [{ key: KEY, reason: 'from one', at: '2026-11-01' }] });
        put(repo, 'check-outcomes.json', { 'ast: Too long': { fixed: 1, dismissed: 0 } });
        put(one, 'check-outcomes.json', { 'ast: Too long': { fixed: 2, dismissed: 1 } });
        put(one, 'rules/r1.json', { id: 'r1' });
        const old = fs.readFileSync(path.join(one, '.rigour', 'review-lessons.json'), 'utf8');

        const byId = new Map(readLessons(two).map(l => [l.id, l]));
        expect([...byId.keys()].sort()).toEqual(['mine', 'same']);
        expect(byId.get('same')).toMatchObject({ text: 'newer words', state: 'verified', evidence: [{ comment: 'd1' }, { comment: 'c9' }] });
        expect(dismissedKeys(two).has(KEY)).toBe(true);
        expect(readOutcomes(two)).toEqual({ 'ast: Too long': { fixed: 3, dismissed: 1 } });
        expect(fs.readdirSync(sharedFile(two, path.join('.rigour', 'rules')))).toEqual(['r1.json']);
        expect(fs.readFileSync(path.join(one, '.rigour', 'review-lessons.json'), 'utf8')).toBe(old);
        expect(readOutcomes(repo)).toEqual({ 'ast: Too long': { fixed: 3, dismissed: 1 } });
    });

    it('is taken in again when an earlier Rigour still running there writes to it, only what it changed', () => {
        const one = worktree(repo, 'one');
        put(one, 'dismissed.json', { version: 1, entries: [{ key: KEY, reason: 'first', at: '2026-11-01' }] });
        put(one, 'check-outcomes.json', { a: { fixed: 2, dismissed: 0 } });
        expect(dismissedKeys(repo).size).toBe(1);
        expect(readOutcomes(repo).a.fixed).toBe(2);
        // Taken back by a person since, in the one copy.
        put(repo, 'dismissed.json', { version: 1, entries: [] });
        put(one, 'dismissed.json', { version: 1, entries: [{ key: KEY, reason: 'first', at: '2026-11-01' }, { key: 'fedcba9876543210', reason: 'second', at: '2026-12-01' }] });
        put(one, 'check-outcomes.json', { a: { fixed: 3, dismissed: 0 } });
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
        expect([...dismissedKeys(repo)]).toEqual(['fedcba9876543210']);
        expect(readOutcomes(repo).a.fixed).toBe(3);
    });

    it('is left alone where the worktree\'s branch commits it', () => {
        const one = worktree(repo, 'one');
        put(one, 'dismissed.json', { version: 1, entries: [{ key: KEY, reason: 'on the branch', at: '2026-11-01' }] });
        git(one, 'add', '-f', '.rigour/dismissed.json');
        expect(dismissedKeys(repo).size).toBe(0);
        expect(savedNotes(repo)).toEqual([]);
        expect(dismissedKeys(one).size).toBe(1);
    });
});
