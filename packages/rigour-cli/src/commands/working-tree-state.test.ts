/**
 * `rigour review` (the README's first command, before any setup) and `rigour brief` leave the working tree as they
 * found it: what Rigour keeps for this machine is in the git directory, an earlier version's `.rigour/` state is still
 * read and never counted as the change, and what a team shares in `.rigour/` still works.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readAgentEvents } from '@rigour-labs/core';
import { briefCommand } from './brief.js';
import { dismissCommand } from './dismiss.js';
import { reviewCommand } from './review.js';

// A person at their terminal types what it asks for; that an agent cannot is only-a-person.test.ts's to show.
vi.mock('./rules-person.js', async original => ({ ...await original<typeof import('./rules-person.js')>(), decidedByAPerson: async () => undefined }));

let repo: string;
let printed: string[];
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const status = () => execFileSync('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }).trimEnd();

beforeEach(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'working-tree-state-')));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src/a.ts'), 'export function add(a: number, b: number) { return a + b; }\n');
    fs.writeFileSync(path.join(repo, 'AGENTS.md'), '# Agents\n\n- Every function in src must keep its parameters typed explicitly.\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feature');
    // Findings on a changed line (a process started and dropped, an export nothing uses), so the review records them.
    fs.writeFileSync(path.join(repo, 'src/a.ts'), "import { exec } from 'child_process';\nexport function add(a: number, b: number) { return a + b; }\nexport const run = (name: string) => exec(`ls ${name}`);\n");
    git('commit', '-qam', 'change');
    printed = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { printed.push(args.map(String).join(' ')); });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // The review ends with process.exit(code): taken as a return, so the report it printed can be read.
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
});
afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** The review's JSON report, with every finding it reported (blocking or not) as `findings`. */
async function review(): Promise<{ control_files_changed: string[]; findings: Array<{ key: string }> }> {
    // The JSON report goes to stdout directly, a write that calls back once flushed.
    let json = '';
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string, done?: () => void) => { json += chunk; done?.(); return true; }) as never);
    try {
        await reviewCommand(repo, { json: true, base: 'main' });
    } finally {
        write.mockRestore();
    }
    const report = JSON.parse(json);
    return { ...report, findings: [...report.failures, ...report.advisory] };
}

describe("Rigour's own state and the user's working tree", () => {
    it('review and brief on a fresh repository leave git status empty; a second review counts nothing of Rigour\'s', async () => {
        const first = await review();
        expect(first.findings.length).toBeGreaterThan(0);
        expect(await briefCommand(repo, 'add a feature', { files: 'src/a.ts', json: true })).toBe(0);
        expect(status()).toBe('');
        expect(fs.existsSync(path.join(repo, '.rigour'))).toBe(false);
        // Kept in the git directory: the event log and the findings the review reported.
        expect(fs.existsSync(path.join(repo, '.git', 'rigour', 'events.jsonl'))).toBe(true);
        expect(fs.existsSync(path.join(repo, '.git', 'rigour', 'reported-findings.json'))).toBe(true);
        const second = await review();
        expect(second.control_files_changed).toEqual([]);
    }, 120_000);

    it("still reads an earlier version's .rigour/ state, and never counts it as the change", async () => {
        const key = (await review()).findings[0].key;
        // As an earlier version left it: the findings record in .rigour/, nothing in the git directory.
        fs.mkdirSync(path.join(repo, '.rigour'));
        fs.renameSync(path.join(repo, '.git', 'rigour', 'reported-findings.json'), path.join(repo, '.rigour', 'reported-findings.json'));
        fs.writeFileSync(path.join(repo, '.rigour', 'events.jsonl'), `${JSON.stringify({ type: 'tool_call', tool: 'rigour_review' })}\n`);
        fs.rmSync(path.join(repo, '.git', 'rigour'), { recursive: true });
        expect((await review()).control_files_changed).toEqual([]);
        // `rigour dismiss` takes only a key this checkout reported: the old record still says which.
        printed = [];
        await dismissCommand(repo, key, { reason: 'the name is a fixed list upstream' });
        expect(printed.join('\n')).toContain(`Dismissed ${key}`);
        expect(readAgentEvents(repo).map(event => event.tool)).toEqual(['rigour_review']);
        expect(fs.existsSync(path.join(repo, '.git', 'rigour', 'events.jsonl'))).toBe(true);
        // No team setup: .rigour/ (the old state and the new dismissal) is kept out of git status.
        expect(status()).toBe('');
    }, 120_000);

    it('in a team setup, a dismissal is the team\'s to commit, and the next review reads it', async () => {
        fs.writeFileSync(path.join(repo, 'rigour.yml'), 'version: 1\n');
        fs.writeFileSync(path.join(repo, '.gitignore'), '.rigour/*\n!.rigour/dismissed.json\n!.rigour/rules/\n');
        git('add', '-A');
        git('commit', '-qm', 'team setup');
        const before = await review();
        const key = before.findings[0].key;
        await dismissCommand(repo, key, { reason: 'the name is a fixed list upstream' });
        expect(status()).toBe('?? .rigour/dismissed.json');
        const after = await review();
        expect(after.findings.map(f => f.key)).not.toContain(key);
        // The branch committed the team setup; the uncommitted dismissal is not on it, and nothing of Rigour's own is.
        expect(after.control_files_changed).toEqual(['rigour.yml']);
    }, 120_000);
});
