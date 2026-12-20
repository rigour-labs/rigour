import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendAgentEvent, readAgentEvents } from '../review/effectiveness.js';
import { dismissFinding } from '../review/quiet.js';
import { diffFromGit } from '../review/git-diff.js';
import { isControlFile } from '../review/trusted-state.js';
import { inLocalState, isLocalStateFile, localStateDir, localStatePath, sharedStateDir } from './local-state.js';

let root: string;
let repo: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const status = () => execFileSync('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }).trimEnd();
const exclude = () => fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8');

beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'local-state-')));
    repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 't@example.com');
    git(repo, 'config', 'user.name', 't');
    git(repo, 'config', 'commit.gpgsign', 'false');
    fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1;\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'base');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("Rigour's machine-local state", () => {
    it('lives in the git directory: the main checkout, a folder inside it, a linked worktree; outside git, in .rigour/', () => {
        expect(localStateDir(repo)).toBe(path.join(repo, '.git', 'rigour'));
        fs.mkdirSync(path.join(repo, 'packages', 'web'), { recursive: true });
        expect(localStateDir(path.join(repo, 'packages', 'web'))).toBe(path.join(repo, '.git', 'rigour', 'in', 'packages', 'web'));
        const linked = path.join(root, 'linked');
        git(repo, 'worktree', 'add', '-q', '-b', 'side', linked);
        // git writes the worktree's git directory as a long path; the temporary folder may be a short (8.3) name on Windows.
        expect(fs.realpathSync.native(path.dirname(localStateDir(linked)))).toBe(fs.realpathSync.native(path.join(repo, '.git', 'worktrees', 'linked')));
        expect(inLocalState(linked, path.join(localStateDir(linked), 'agent-session.json'))).toBe(true);
        const plain = path.join(root, 'plain');
        fs.mkdirSync(plain);
        expect(localStateDir(plain)).toBe(path.join(plain, '.rigour'));
    });

    it('leaves git status as it was: the event log is written and read there', () => {
        appendAgentEvent(repo, { type: 'tool_call', tool: 'rigour_review' });
        expect(status()).toBe('');
        expect(fs.existsSync(path.join(repo, '.rigour'))).toBe(false);
        expect(readAgentEvents(repo).map(event => event.tool)).toEqual(['rigour_review']);
        expect(fs.existsSync(path.join(repo, '.git', 'rigour', 'events.jsonl'))).toBe(true);
    });

    it("still reads what an earlier version left in .rigour/: copied in once, the old copy untouched, then kept out of git status", () => {
        fs.mkdirSync(path.join(repo, '.rigour'));
        fs.writeFileSync(path.join(repo, '.rigour', 'events.jsonl'), `${JSON.stringify({ type: 'tool_call', tool: 'old' })}\n`);
        expect(status()).toBe('?? .rigour/events.jsonl');
        expect(readAgentEvents(repo).map(event => event.tool)).toEqual(['old']);
        appendAgentEvent(repo, { type: 'tool_call', tool: 'new' });
        expect(readAgentEvents(repo).map(event => event.tool)).toEqual(['old', 'new']);
        // The old file is left as it was, never rewritten, and no longer shows as an untracked change.
        expect(fs.readFileSync(path.join(repo, '.rigour', 'events.jsonl'), 'utf8')).not.toContain('new');
        expect(status()).toBe('');
        expect(exclude()).toContain('.rigour/');
    });

    it('copies a folder an earlier version left, and never overwrites state already in the git directory', () => {
        fs.mkdirSync(path.join(repo, '.rigour', 'agent-fixes', 'resolved'), { recursive: true });
        fs.writeFileSync(path.join(repo, '.rigour', 'agent-fixes', 'resolved', 'x.json'), '{}');
        expect(fs.existsSync(path.join(localStatePath(repo, 'agent-fixes'), 'resolved', 'x.json'))).toBe(true);
        fs.writeFileSync(localStatePath(repo, 'reported-findings.json'), '{"new":"kept"}');
        fs.writeFileSync(path.join(repo, '.rigour', 'reported-findings.json'), '{"old":"ignored"}');
        expect(fs.readFileSync(localStatePath(repo, 'reported-findings.json'), 'utf8')).toBe('{"new":"kept"}');
    });

    it("never counts an earlier version's state in .rigour/ as the change, or as one of Rigour's settings", () => {
        fs.mkdirSync(path.join(repo, '.rigour'));
        for (const name of ['events.jsonl', 'reported-findings.json', 'adaptive-history.json']) fs.writeFileSync(path.join(repo, '.rigour', name), '{}\n');
        fs.writeFileSync(path.join(repo, '.rigour', 'dismissed.json'), '{"version":1,"entries":[]}\n');
        const diff = diffFromGit(repo);
        expect(diff).not.toContain('events.jsonl');
        expect(diff).not.toContain('reported-findings.json');
        expect(diff).toContain('b/.rigour/dismissed.json');
        expect(isLocalStateFile('.rigour/events.jsonl')).toBe(true);
        expect(isLocalStateFile('.rigour/agent-fixes/open.json')).toBe(true);
        expect(isLocalStateFile('.rigour/dismissed.json')).toBe(false);
        expect(isLocalStateFile('.rigour/rules/x.json')).toBe(false);
        expect(isControlFile('.rigour/reported-findings.json')).toBe(false);
        expect(isControlFile('.rigour/dismissed.json')).toBe(true);
        expect(isControlFile('rigour.yml')).toBe(true);
    });

    it('is out of bounds for an agent edit, like .rigour/', () => {
        expect(inLocalState(repo, '.git/rigour/agent-session.json')).toBe(true);
        expect(inLocalState(repo, path.join(repo, '.git', 'rigour'))).toBe(true);
        expect(inLocalState(repo, '.git/config')).toBe(false);
        expect(inLocalState(repo, 'src/a.ts')).toBe(false);
    });
});

describe('.rigour/, for what a team may share', () => {
    const key = 'abcdef0123456789';

    it('without a team setup, a dismissal first puts .rigour/ in .git/info/exclude: git status stays clean', () => {
        expect(dismissFinding(repo, key, 'held one level up')).toBe(true);
        expect(fs.existsSync(path.join(repo, '.rigour', 'dismissed.json'))).toBe(true);
        expect(exclude().split('\n')).toContain('.rigour/');
        expect(status()).toBe('');
        // Shared on purpose, it stays shared: a tracked file is never hidden by the exclude line.
        git(repo, 'add', '-f', '.rigour/dismissed.json');
        git(repo, 'commit', '-qm', 'share');
        expect(dismissFinding(repo, 'bbbbbbbbbbbbbbbb', 'another')).toBe(true);
        expect(status()).toBe(' M .rigour/dismissed.json');
    });

    it('in a team setup (committed rigour.yml), the dismissal is left for the team to commit', () => {
        fs.writeFileSync(path.join(repo, 'rigour.yml'), 'version: 1\n');
        git(repo, 'add', 'rigour.yml');
        git(repo, 'commit', '-qm', 'team');
        expect(dismissFinding(repo, key, 'held one level up')).toBe(true);
        expect(exclude()).not.toContain('.rigour/');
        expect(status()).toBe('?? .rigour/dismissed.json');
    });

    it('in a team setup by .gitignore, the shared files show and everything else stays ignored', () => {
        fs.writeFileSync(path.join(repo, '.gitignore'), '.rigour/*\n!.rigour/dismissed.json\n!.rigour/rules/\n');
        git(repo, 'add', '.gitignore');
        git(repo, 'commit', '-qm', 'team');
        const dir = sharedStateDir(repo);
        fs.mkdirSync(path.join(dir, 'rules'));
        fs.writeFileSync(path.join(dir, 'rules', 'r.json'), '{}');
        fs.writeFileSync(path.join(dir, 'review-lessons.json'), '{}');
        expect(exclude()).not.toContain('.rigour/');
        expect(status()).toBe('?? .rigour/rules/r.json');
    });
});
