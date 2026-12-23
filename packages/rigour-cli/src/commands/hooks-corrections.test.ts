/** A person's correction of an agent's work, from the hooks that find it to the question they are asked. */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openQuestions, readLessons } from '@rigour-labs/core';
import * as input from './hook-input.js';
import { hooksCheckCommand } from './hooks.js';
import { hooksPushCommand, isCommit } from './hooks-push.js';
import { hooksStopCommand } from './hooks-stop.js';
import { learnReviewsCommand } from './learn-reviews.js';

const AGENT = 'export const page = (rows: number[]) => rows.slice(0, 10000);\n';
const FIXED = 'export const page = (rows: number[], after: number) => rows.filter(r => r > after).slice(0, 500);\n';
let repo: string;
let file: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

beforeEach(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-corrections-')));
    file = path.join(repo, 'page.ts');
    git('init', '-q', '-b', 'main');
    for (const [k, v] of [['user.email', 'pat@example.com'], ['user.name', 'Pat'], ['commit.gpgsign', 'false']]) git('config', k, v);
    fs.writeFileSync(path.join(repo, 'README.md'), 'x\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    vi.spyOn(console, 'log').mockReturnValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

const hook = (event: object) => JSON.stringify({ session_id: 's1', cwd: repo, ...event });
const edit = { tool_name: 'Write', tool_input: { file_path: '', content: AGENT } };
async function agentWrites(body = AGENT): Promise<void> {
    const call = { ...edit, tool_input: { file_path: file, content: body } };
    vi.spyOn(input, 'hookStdin').mockResolvedValueOnce(hook({ hook_event_name: 'PreToolUse', ...call })).mockResolvedValueOnce(hook({ hook_event_name: 'PostToolUse', ...call }));
    await hooksCheckCommand(repo, { mode: 'dlp', stdin: true });
    fs.writeFileSync(file, body);
    await hooksCheckCommand(repo, { stdin: true });
}
const stop = (session = 's1') => hooksStopCommand('claude', JSON.stringify({ session_id: session, cwd: repo }), repo);

describe('a person\'s correction', () => {
    it('committed before the agent stops: the agent words it once, and the person is asked', async () => {
        await agentWrites();
        fs.writeFileSync(file, FIXED);
        git('add', '-A');
        git('commit', '-qm', 'page by id');
        const { decision, reason } = JSON.parse(await stop());
        expect(decision).toBe('block');
        expect(reason).toContain('rigour learn-reviews --word');
        const key = /edit-[0-9a-f]{12}/.exec(reason)![0];
        await learnReviewsCommand(repo, { word: key, as: 'Page with a cursor, never one large slice.' });
        expect(openQuestions(repo)).toEqual([expect.objectContaining({ kind: 'lesson', key, proposal: 'Page with a cursor, never one large slice.' })]);
        expect(readLessons(repo)).toEqual([]);
        expect(JSON.parse(await stop()).systemMessage).toContain('Page with a cursor, never one large slice.'); // to the person, not the agent
        expect(await stop()).toBe('');
    });

    it('is not lost when the agent goes on to write the file again', async () => {
        await agentWrites();
        fs.writeFileSync(file, FIXED);
        await agentWrites(`${FIXED}export const other = 1;\n`);
        expect(await stop()).toContain('10000');
    });

    it('is not lost when the agent commits it', async () => {
        await agentWrites();
        fs.writeFileSync(file, FIXED);
        await hooksPushCommand(hook({ tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'git add -A && git commit -m x' } }), repo);
        git('add', '-A');
        git('commit', '-qm', 'x');
        expect(await stop()).toContain('10000');
    });

    it('knows a command that commits', () => {
        for (const yes of ['git commit -m x', 'git add -A && git commit -am x', 'git -c user.name=x commit', '(git commit)', 'cd a; git -C b commit']) expect(isCommit(yes), yes).toBe(true);
        for (const no of ['git log commit', 'echo git commit-tree', 'git commit-graph write', 'git status']) expect(isCommit(no), no).toBe(false);
    });
});
