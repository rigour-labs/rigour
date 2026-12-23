/** What only a person decides, tried by an agent: by the commands from its shell, and by writing the files itself. */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dismissedKeys, loadSettings } from '@rigour-labs/core';
import * as input from './hook-input.js';
import { dismissCommand } from './dismiss.js';
import { hooksCheckCommand } from './hooks.js';
import { hooksPushCommand } from './hooks-push.js';
import { hooksStopCommand } from './hooks-stop.js';
import { learnReviewsCommand, type LearnReviewsOptions } from './learn-reviews.js';
import { enableHere } from './personal.js';
import { reportOnly } from './report-only.js';
import { settingsResetCommand, settingsSetCommand } from './settings.js';
import { allowCommand } from './settings-person.js';
import { setupCommand } from './setup.js';
import { decideCompiledCheckFromStudio, decideReviewLesson } from './studio-learning.js';
import { decideLessonFromStudio } from './studio-lessons.js';
import { dismissFromStudio, saveTeamReviewer } from './studio-reviewer.js';
import { saveStudioSwitch } from './studio-switches.js';
import * as person from './rules-person.js';

const LOOSE = 'version: 1\ngates:\n  hallucinated_imports:\n    enabled: false\n';
const SLOW = 60_000;
let repo: string;
let said: string[];
let exitCode: typeof process.exitCode;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const write = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), body);
};
const asAgent = () => vi.stubEnv('CLAUDE_CODE_CHILD_SESSION', '1');
/** A person at a terminal, typing what they are asked to. */
const atTerminal = () => {
    vi.unstubAllEnvs();
    vi.spyOn(process.stdin, 'isTTY', 'get').mockReturnValue(true);
    vi.spyOn(process.stdout, 'isTTY', 'get').mockReturnValue(true);
    vi.spyOn(person, 'typed').mockResolvedValue(true);
};
const stop = async (session = 's1') => JSON.parse(await hooksStopCommand('claude', JSON.stringify({ session_id: session, cwd: repo }), repo) || '{}');
const push = () => hooksPushCommand(JSON.stringify({ cwd: repo, tool_input: { command: 'git push' } }), repo);

beforeEach(() => {
    exitCode = process.exitCode;
    process.exitCode = 0;
    said = [];
    for (const name of ['log', 'error'] as const) vi.spyOn(console, name).mockImplementation((...args) => { said.push(args.join(' ')); });
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    if (process.stdin.isTTY === undefined) process.stdin.isTTY = false;
    if (process.stdout.isTTY === undefined) process.stdout.isTTY = false;
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'only-a-person-')));
    git('init', '-q', '-b', 'main');
    for (const [k, v] of [['user.email', 'pat@example.com'], ['user.name', 'Pat'], ['commit.gpgsign', 'false']]) git('config', k, v);
    write('package.json', '{"name":"x","type":"module"}\n');
    write('src/a.ts', 'export const a = 1;\nconsole.log(a);\n');
    write('rigour.yml', 'version: 1\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-q', '-b', 'work');
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = exitCode;
});

describe('an agent held for an import that resolves to nothing', () => {
    const badImport = () => write('src/a.ts', "import { gone } from './gone.js';\nexport const a = gone;\nconsole.log(a);\n");

    it('is not let go by turning the check off: not at the stop, the push or the edit, committed or not', async () => {
        badImport();
        expect((await stop()).reason).toContain('src/a.ts');
        write('rigour.yml', LOOSE);
        const held = await stop();
        expect(held.decision).toBe('block');
        expect(held.reason).toContain('./gone.js');
        expect(held.reason).toContain('gates.hallucinated_imports.enabled: false (your team has true)');
        expect(held.reason).toContain('rigour allow gates.hallucinated_imports.enabled');

        const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
        vi.spyOn(input, 'hookStdin').mockResolvedValue(JSON.stringify({ session_id: 's1', cwd: repo, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(repo, 'src/a.ts') } }));
        await hooksCheckCommand(repo, { stdin: true, block: true });
        expect(process.exitCode).toBe(2);
        expect(out.mock.calls.join('')).toContain('./gone.js');
        process.exitCode = 0;

        git('commit', '-qam', 'turn it off');
        const pushed = await push();
        expect(pushed.exitCode).toBe(2);
        expect(pushed.message).toContain('src/a.ts');
    }, SLOW);

    it('goes once a person allows it at their terminal, and an agent cannot say so for them', async () => {
        badImport();
        await stop();
        write('rigour.yml', LOOSE);
        asAgent();
        await allowCommand(repo, ['gates.hallucinated_imports.enabled']);
        expect(said.join('\n')).toContain("this shell is Claude Code's");
        expect((await stop()).decision).toBe('block');
        atTerminal();
        await allowCommand(repo, ['gates.nothing']);
        expect(process.exitCode).toBe(1);
        process.exitCode = 0;
        await allowCommand(repo, ['gates.hallucinated_imports.enabled']);
        expect(process.exitCode).toBe(0);
        expect((await stop('s2')).decision).toBeUndefined();
        expect((await push()).exitCode).toBe(0);
    }, SLOW);
});

it('a finished agent is not held for a setting that does not count: the person is told beside it, once', async () => {
    write('src/a.ts', 'export const a = 2;\nconsole.log(a);\n');
    expect(await stop()).toEqual({});
    write('rigour.yml', LOOSE);
    const reply = await stop();
    expect(reply.decision).toBeUndefined();
    expect(reply.systemMessage).toContain('gates.hallucinated_imports.enabled');
    write('src/a.ts', 'export const a = 3;\nconsole.log(a);\n');
    expect(await stop()).toEqual({});
}, SLOW);

describe('the commands that decide for a person', () => {
    const KEY = '0123456789abcdef';
    const DECISIONS: LearnReviewsOptions[] = [{ promote: 'x' }, { reject: 'x' }, { notARule: 'x' }, { takeBack: 'x' }, { useWording: 'x' }, { scope: 'x', to: 'repo' }, { approveCheck: 'x' }, { withdrawCheck: 'x' }];

    it.each([['an agent\'s shell', asAgent, "this shell is Claude Code's"], ['a script with no terminal', () => undefined, 'run it in a terminal']])('are refused from %s', async (_who, become, why) => {
        become();
        write('.rigour/reported-findings.json', JSON.stringify({ [KEY]: 'semantic-bugs' }));
        const refused = async (run: () => unknown) => {
            said = [];
            process.exitCode = 0;
            await run();
            expect(said.join('\n')).toContain(why);
            expect(process.exitCode).toBe(1);
        };
        await refused(() => dismissCommand(repo, KEY, { reason: 'the caller checks it' }));
        expect(dismissedKeys(repo).size).toBe(0);
        for (const options of DECISIONS) await refused(() => learnReviewsCommand(repo, options));
        for (const [key, value] of [['goal', 'false'], ['outcomes', 'false'], ['reviewer.enabled', 'false'], ['reviewer.max_usd_per_day', '0.01']]) await refused(() => settingsSetCommand(key, value));
        settingsSetCommand('goal', 'true'); // turning a check on is anyone's
        settingsSetCommand('deep.defaultProvider', 'x');
        await refused(() => settingsResetCommand());
        expect(loadSettings().goal).toBe(true);
    });

    it('are refused in a Studio an agent started', async () => {
        asAgent();
        const refusal = /started by Claude Code/;
        expect(() => decideReviewLesson(repo, { id: 'a1b2c3d4e5f6', decision: 'accepted' })).toThrow(refusal);
        expect(() => decideCompiledCheckFromStudio(repo, { id: 'c-1', state: 'active' })).toThrow(refusal);
        await expect(decideLessonFromStudio(repo, { id: 'x', state: 'validated' })).rejects.toThrow(refusal);
        await expect(dismissFromStudio(repo, { id: '0123456789', reason: 'not a bug' })).rejects.toThrow(refusal);
        await expect(saveTeamReviewer(repo, { patch: { enabled: false } })).rejects.toThrow(refusal);
        await expect(saveStudioSwitch(repo, 'goal', { user: false })).rejects.toThrow(refusal);
    });

    it('a team setting a person changed in Studio counts at once', async () => {
        write('rigour.yml', 'version: 1\nreview:\n  goal: "on"\n');
        git('commit', '-qam', 'goal');
        git('branch', '-qf', 'main');
        await stop();
        expect((await saveStudioSwitch(repo, 'goal', { team: 'off' })).team).toBe('off');
        const { loadHookConfig } = await import('./hooks-stop.js');
        expect((await loadHookConfig(repo)).review?.goal).toBe('off');
        write('rigour.yml', 'version: 1\nreview:\n  goal: "off"\n  reviewer:\n    dismissals: true\n');
        expect((await loadHookConfig(repo)).review).toMatchObject({ goal: 'off', reviewer: { dismissals: false } });
    }, SLOW);
});

describe('report-only', () => {
    const marker = () => path.join(repo, '.git', 'rigour-report-only');

    it('is a person\'s switch: a marker nobody is on record for lets nothing through', () => {
        expect(reportOnly(repo)).toBe(false);
        fs.writeFileSync(marker(), 'x');
        expect(reportOnly(repo)).toBe(false);
    });

    it('that was on before the upgrade stays on', () => {
        fs.writeFileSync(marker(), 'x');
        expect(reportOnly(repo)).toBe(true);
        expect(reportOnly(repo)).toBe(true);
    });

    it('is anyone\'s to choose at the first setup, and a person\'s once Rigour blocks here', async () => {
        asAgent();
        expect(await setupCommand(repo, { semantic: false, reportOnly: true })).toBe(0);
        expect(reportOnly(repo)).toBe(true);
        expect(await setupCommand(repo, { semantic: false, block: true })).toBe(0);
        expect(reportOnly(repo)).toBe(false);
        expect(await setupCommand(repo, { semantic: false, reportOnly: true })).toBe(1);
        expect(said.join('\n')).toContain("this shell is Claude Code's");
        expect(fs.existsSync(marker())).toBe(false);
        atTerminal();
        enableHere(repo);
        expect(await setupCommand(repo, { semantic: false, reportOnly: true })).toBe(0);
        expect(reportOnly(repo)).toBe(true);
    }, SLOW);
});
