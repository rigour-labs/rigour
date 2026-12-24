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
import { leftRunning } from './shell-writes.js';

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

    /** What an agent's shell command wrote, by the hooks around it; `event` is the one Claude Code sends after it. */
    async function shell(command: string, work: () => void, more: object = {}, event = 'PostToolUse', cwd = repo): Promise<void> {
        const call = { cwd, tool_name: 'Bash', tool_use_id: `t${Math.random()}`, tool_input: { command, ...more } };
        await hooksPushCommand(hook({ hook_event_name: 'PreToolUse', ...call }), repo);
        work();
        vi.spyOn(input, 'hookStdin').mockResolvedValueOnce(hook({ hook_event_name: event, ...call }));
        await hooksCheckCommand(repo, { stdin: true });
    }
    const quiet = async () => { expect(await stop()).toBe(''); expect(openQuestions(repo)).toEqual([]); };

    it('is not what a command that failed wrote, nor the fix a commit hook made before it refused', async () => {
        await agentWrites();
        await shell("sed -i 's/10000/500/' page.ts && false", () => fs.writeFileSync(file, AGENT.replace('10000', '500')), {}, 'PostToolUseFailure');
        await quiet();
        await shell('git commit -am x', () => fs.writeFileSync(file, AGENT.replace('10000', '400')), {}, 'PostToolUseFailure');
        await quiet();
    });

    it('is not what a command wrote in another worktree', async () => {
        const other = `${repo}-other`;
        git('worktree', 'add', '-q', '-b', 'other', other);
        const [first, theirs] = [file, path.join(other, 'page.ts')];
        file = theirs;
        await agentWrites();
        file = first;
        for (const command of [`cd ${other} && sed -i 's/10000/500/' page.ts`, `git -C "${other}" apply x.patch`]) {
            await shell(command, () => fs.writeFileSync(theirs, AGENT.replace('10000', command.length.toString())));
            expect(await hooksStopCommand('claude', JSON.stringify({ session_id: 's1', cwd: other }), other)).toBe('');
        }
    });

    it.each([['asked to run in the background', 'node gen.js', { run_in_background: true }], ['ended with &', 'node gen.js > out.log 2>&1 &', {}]])('is not what a command left running wrote (%s)', async (_, command, more) => {
        await agentWrites();
        await shell(command, () => undefined, more);
        fs.writeFileSync(file, FIXED);
        await quiet();
    });

    it('is found from a folder inside, where the agent\'s shell ended up', async () => {
        await agentWrites();
        fs.writeFileSync(file, FIXED);
        fs.mkdirSync(path.join(repo, 'packages'));
        expect(await hooksStopCommand('claude', JSON.stringify({ session_id: 's1', cwd: path.join(repo, 'packages') }), repo)).toContain('10000');
    });

    it('knows a command that goes on after its call', () => {
        for (const yes of ['npm run dev &', '(a & b)', 'node x & wait']) expect(leftRunning({ command: yes }), yes).toBe(true);
        for (const no of ['a && b', 'a 2>&1', 'a &> out', 'a >&2', 'cat <&3', 'a |& b']) expect(leftRunning({ command: no }), no).toBe(false);
    });

    it('knows a command that commits', () => {
        for (const yes of ['git commit -m x', 'git add -A && git commit -am x', 'git -c user.name=x commit', '(git commit)', 'cd a; git -C b commit']) expect(isCommit(yes), yes).toBe(true);
        for (const no of ['git log commit', 'echo git commit-tree', 'git commit-graph write', 'git status']) expect(isCommit(no), no).toBe(false);
    });
});
