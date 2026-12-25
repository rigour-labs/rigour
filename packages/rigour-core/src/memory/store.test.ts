/** Notes are one for the repository: every worktree and folder reads and writes the same ones, and what each kept before is not lost. */
import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadDLPFeedbackStoreSync, recordDLPFeedback } from '../hooks/dlp-feedback.js';
import { runHookChecker } from '../hooks/checker.js';
import { buildBriefing, buildFileBriefing } from '../brief/briefing.js';
import { repositoryIdSync, sameRepositoryIds } from '../storage/repository-origin.js';
import { pathNamed } from '../utils/local-state.js';
import { linkedWorktrees } from '../utils/worktrees.js';
import { changeNotes, memoryFile, olderNotes, savedNotes } from './store.js';

let root: string;
let repo: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const worktree = (from: string, name: string) => {
    const dir = path.join(root, name);
    git(from, 'worktree', 'add', '-q', '-b', name, dir);
    return dir;
};
const remember = (cwd: string, key: string, value: string, timestamp = '2026-12-01T10:00:00.000Z') => changeNotes(cwd, 'repo', notes => { notes[key] = { value, timestamp }; });
/** What an earlier version wrote: a file of its own for the checkout, by its git directory or its `.rigour/`. */
const oldNotes = (file: string, notes: Record<string, [string, string]>) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ memories: Object.fromEntries(Object.entries(notes).map(([key, [value, timestamp]]) => [key, { value, timestamp }])) }));
};
const kept = (cwd: string) => Object.fromEntries(savedNotes(cwd).map(n => [n.key, n.value]));

beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'notes-')));
    repo = path.join(root, 'repo');
    fs.mkdirSync(path.join(repo, 'packages', 'web'), { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    for (const [key, value] of [['user.email', 't@example.com'], ['user.name', 't'], ['commit.gpgsign', 'false']]) git(repo, 'config', key, value);
    fs.writeFileSync(path.join(repo, 'packages', 'web', 'a.ts'), 'export const a = 1;\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'base');
});
afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('notes in a repository with several worktrees', () => {
    it('never shares notes through a partial Git directory above unrelated projects', () => {
        const a = path.join(root, 'orders');
        const b = path.join(root, 'billing');
        for (const dir of [a, b, path.join(root, '.git', 'info')]) fs.mkdirSync(dir, { recursive: true });
        remember(a, 'units', 'Use cents');
        expect(kept(a)).toEqual({ units: 'Use cents' });
        expect(kept(b)).toEqual({});
        expect(memoryFile(a, 'repo')).toBe(path.join(a, '.rigour', 'memory.json'));
        expect(memoryFile(repo, 'repo')).toBe(path.join(repo, '.git', 'rigour', 'memory.json'));
    });

    it('saved in one are in the brief of the next, of the main checkout and of a folder inside', () => {
        const [one, two] = [worktree(repo, 'one'), worktree(repo, 'two')];
        remember(one, 'retry_policy', 'Wrap outbound HTTP calls in withRetry from lib/net.');
        for (const cwd of [repo, two]) {
            expect(buildBriefing(cwd, { goal: 'retry the outbound http calls' }).items.map(i => i.id)).toEqual(['note:repo:retry_policy']);
            expect(buildFileBriefing(cwd, 'src/a.ts', { written: 'await withRetry(load)' }).items.map(i => i.id)).toEqual(['note:repo:retry_policy']);
        }
        expect(kept(path.join(two, 'packages', 'web'))).toEqual({ retry_policy: 'Wrap outbound HTTP calls in withRetry from lib/net.' });
        expect(memoryFile(two, 'repo')).toBe(path.join(repo, '.git', 'rigour', 'memory.json'));
        expect(git(two, 'status', '--porcelain')).toBe('');
    });

    it('are one in a bare repository with worktrees, and a submodule keeps its own', () => {
        const bare = path.join(root, 'bare.git');
        execFileSync('git', ['clone', '-q', '--bare', repo, bare]);
        const [one, two] = [worktree(bare, 'b1'), worktree(bare, 'b2')];
        remember(one, 'k', 'from b1');
        expect(kept(two)).toEqual({ k: 'from b1' });
        git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', bare, 'lib');
        remember(path.join(repo, 'lib'), 'sub', 'of the submodule');
        expect(kept(repo)).toEqual({});
        expect(kept(path.join(repo, 'lib'))).toEqual({ sub: 'of the submodule' });
    });

    it('come with the credential scan\'s corrections; an agent\'s edit of either, from any worktree, is refused', async () => {
        const [one, two] = [worktree(repo, 'one'), worktree(repo, 'two')];
        await recordDLPFeedback(one, { type: 'password_assignment', match: 'password = "example"', confidence: 60 });
        expect(loadDLPFeedbackStoreSync(two).entries).toHaveLength(1);
        fs.mkdirSync(path.join(repo, '.rigour'));
        for (const file of [memoryFile(two, 'repo'), path.join(repo, '.rigour', 'review-lessons.json')]) {
            fs.writeFileSync(file, '{}');
            const result = await runHookChecker({ cwd: two, files: [file] });
            expect(result.failures.map(f => f.message).join()).toContain("is Rigour's own state");
        }
    });

    it('a repository with no remote is one repository to the local store too', () => {
        const linked = worktree(repo, 'linked');
        expect(repositoryIdSync(linked)).toBe(repositoryIdSync(repo));
        expect(sameRepositoryIds(linked)).toHaveLength(2); // and what an earlier version filed under the worktree is still found
        const byLink = path.join(root, 'by-link');
        fs.symlinkSync(repo, byLink, 'junction');
        expect(repositoryIdSync(byLink)).toBe(repositoryIdSync(repo)); // however its path is written
    });
});

describe('notes an earlier version kept per worktree', () => {
    it('are taken in from every worktree and folder, nothing lost: the newer of two is the note, the older is kept beside', () => {
        const [one, two] = [worktree(repo, 'one'), worktree(repo, 'two')];
        const gitDir = (name: string) => path.join(repo, '.git', 'worktrees', name, 'rigour');
        oldNotes(path.join(repo, '.git', 'rigour', 'memory.json'), { units: ['Money is integer cents.', '2026-11-01T00:00:00.000Z'], kept: ['main', '2026-11-01T00:00:00.000Z'] });
        oldNotes(path.join(gitDir('one'), 'memory.json'), { units: ['Money is a Decimal.', '2026-12-01T00:00:00.000Z'], one: ['only in one', '2026-11-02T00:00:00.000Z'], kept: ['main', '2026-11-09T00:00:00.000Z'] });
        oldNotes(path.join(gitDir('one'), 'in', 'packages', 'web', 'memory.json'), { web: ['from a folder', '2026-11-03T00:00:00.000Z'] });
        oldNotes(path.join(two, '.rigour', 'memory.json'), { units: ['Money is a float.', '2026-10-01T00:00:00.000Z'], two: ['from .rigour', '2026-10-01T00:00:00.000Z'] });
        // Left by a version before that and copied since: not read a second time.
        oldNotes(path.join(repo, '.rigour', 'memory.json'), { stale: ['forgotten since', '2026-01-01T00:00:00.000Z'] });

        expect(kept(two)).toEqual({ units: 'Money is a Decimal.', kept: 'main', one: 'only in one', web: 'from a folder', two: 'from .rigour' });
        expect(olderNotes(repo, 'units').map(n => n.value)).toEqual(['Money is integer cents.', 'Money is a float.']);
        expect(olderNotes(repo, 'kept')).toEqual([]);
        expect(JSON.parse(fs.readFileSync(path.join(gitDir('one'), 'memory.json'), 'utf8')).memories.units.value).toBe('Money is a Decimal.');
        expect(kept(one)).toEqual(kept(repo));
    });

    it('forgotten since stay forgotten, and one an earlier Rigour still running there saves later is taken in', () => {
        worktree(repo, 'one');
        const old = path.join(repo, '.git', 'worktrees', 'one', 'rigour', 'memory.json');
        oldNotes(old, { a: ['first', '2026-11-01T00:00:00.000Z'] });
        expect(kept(repo)).toEqual({ a: 'first' });
        changeNotes(repo, 'repo', notes => { delete notes.a; });
        oldNotes(old, { a: ['first', '2026-11-01T00:00:00.000Z'], b: ['second', '2026-12-01T00:00:00.000Z'] });
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
        expect(kept(repo)).toEqual({ b: 'second' });
    });

    it('are never written over a shared file that could not be read just now', () => {
        worktree(repo, 'one');
        oldNotes(path.join(repo, '.git', 'worktrees', 'one', 'rigour', 'memory.json'), { a: ['first', '2026-11-01T00:00:00.000Z'] });
        const half = '{"memories": {"main": {"value": "ha';
        fs.mkdirSync(path.join(repo, '.git', 'rigour'));
        fs.writeFileSync(path.join(repo, '.git', 'rigour', 'memory.json'), half);
        expect(kept(repo)).toEqual({});
        expect(fs.readFileSync(path.join(repo, '.git', 'rigour', 'memory.json'), 'utf8')).toBe(half);
        remember(repo, 'b', 'new');
        expect(kept(repo)).toMatchObject({ b: 'new' });
        const aside = fs.readdirSync(path.join(repo, '.git', 'rigour')).find(name => name.startsWith('memory.json.unreadable-'))!;
        expect(fs.readFileSync(path.join(repo, '.git', 'rigour', aside), 'utf8')).toBe(half);
    });

    it('two processes at once each keep what they saved, and take the old ones in once', async () => {
        const dirs = ['one', 'two', 'three', 'four'].map(name => worktree(repo, name));
        oldNotes(path.join(repo, '.git', 'worktrees', 'one', 'rigour', 'memory.json'), { units: ['new', '2026-12-01T00:00:00.000Z'], old: ['kept', '2026-11-01T00:00:00.000Z'] });
        oldNotes(path.join(repo, '.git', 'rigour', 'memory.json'), { units: ['was', '2026-11-01T00:00:00.000Z'] });
        const module = fileURLToPath(new URL('./store.ts', import.meta.url));
        const script = `import { changeNotes } from ${JSON.stringify(pathToFileURL(module).href)}; for (let i = 0; i < 10; i++) changeNotes(process.argv[1], 'repo', n => { n[process.argv[2] + i] = { value: String(i), timestamp: 't' }; });`;
        await Promise.all(dirs.map((dir, n) => new Promise<void>((done, fail) => {
            const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, dir, `p${n}-`], { cwd: path.dirname(module), stdio: ['ignore', 'ignore', 'pipe'] });
            let err = '';
            child.stderr.on('data', chunk => { err += chunk; });
            child.on('error', fail);
            child.on('close', code => (code === 0 ? done() : fail(new Error(err))));
        })));
        const all = kept(repo);
        expect(Object.keys(all)).toHaveLength(42);
        expect(all).toMatchObject({ units: 'new', old: 'kept', 'p0-9': '9', 'p3-0': '0' });
        expect(olderNotes(repo, 'units').map(n => n.value)).toEqual(['was']);
    }, 60_000);
});

describe('the paths git writes for its worktrees', () => {
    it('are read in every form: absolute or relative, forward slashes on Windows, a line end after it', () => {
        expect(pathNamed('C:\\repo\\.git\\worktrees\\one', 'D:/work/one/.git\r\n', path.win32)).toBe('D:\\work\\one\\.git');
        expect(pathNamed('C:\\repo\\.git\\worktrees\\one', '../../../../one/.git\n', path.win32)).toBe('C:\\one\\.git');
        expect(pathNamed('C:\\repo\\.git\\modules\\lib', '"../../../lib"', path.win32)).toBe('C:\\repo\\lib');
        const linked = worktree(repo, 'linked');
        const gitDir = path.join(repo, '.git', 'worktrees', 'linked');
        fs.writeFileSync(path.join(gitDir, 'gitdir'), '../../../../linked/.git\r\n');
        fs.rmSync(path.join(linked, '.git')); // hidden on Windows, where a hidden file cannot be written over
        fs.writeFileSync(path.join(linked, '.git'), 'gitdir: ../repo/.git/worktrees/linked\r\n');
        expect(linkedWorktrees(path.join(repo, '.git'))).toEqual([{ gitDir, top: linked }]);
        remember(linked, 'k', 'v');
        expect(kept(repo)).toEqual({ k: 'v' });
    });
});
