import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendTaskEvent } from '@rigour-labs/core';
import { checkRepoSetup } from './repo-setup.js';
import { cliCommandLine } from './hook-cli.js';
import { launcherScript, machineLoader, repoLoader } from './launcher.js';

let cwd: string;
const write = (rel: string, body: string) => { fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true }); fs.writeFileSync(path.join(cwd, rel), body); };
const savedAgentHome = process.env.RIGOUR_AGENT_HOME;
beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-'));
    process.env.RIGOUR_AGENT_HOME = path.join(cwd, '.agent-home'); // the user-level agent configs: never the real ones
});
afterEach(() => {
    if (savedAgentHome === undefined) delete process.env.RIGOUR_AGENT_HOME; else process.env.RIGOUR_AGENT_HOME = savedAgentHome;
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const now = new Date('2026-10-09T12:00:00Z');
const byId = async (id: string) => (await checkRepoSetup(cwd, now, [])).find(c => c.id === id)!;

describe('checkRepoSetup', () => {
    it('says working only when the hook fired this week, not because a file exists', async () => {
        write('.claude/settings.json', JSON.stringify({ hooks: { PostToolUse: [{ hooks: [{ command: 'rigour hooks check --stdin' }] }] } }));
        expect(await byId('edit')).toMatchObject({ state: 'set up', detail: 'Configured; has not fired here yet' });
        write('.rigour/events.jsonl', JSON.stringify({ type: 'hook_check', timestamp: '2026-10-09T11:50:00Z' }) + '\n');
        expect(await byId('edit')).toMatchObject({ state: 'working', detail: '1 edit check this week · last 10 min ago' });
    });

    it('tells a Codex that has run Rigour\'s hooks from one that never did, since it skips an untrusted hook silently', async () => {
        execFileSync('git', ['-C', cwd, 'init', '-q', '-b', 'main']);
        expect(await byId('codex')).toBeUndefined();
        write('.codex/hooks.json', JSON.stringify({ hooks: { PostToolUse: [{ hooks: [{ command: 'rigour hooks run --tool codex --block' }] }], Stop: [{ hooks: [{ command: 'rigour hooks run --tool codex --block' }] }] } }));
        expect(await byId('codex')).toMatchObject({ state: 'set up', detail: 'Installed; none has ever run here', fix: expect.stringContaining('type /hooks') });
        expect((await byId('edit')).name).toBe('Checks Codex as it writes');
        expect((await byId('stop')).state).toBe('set up');
        appendTaskEvent(cwd, { kind: 'edit-check', agent: 'claude' });
        expect((await byId('codex')).state).toBe('set up'); // another agent's
        appendTaskEvent(cwd, { kind: 'edit-check', agent: 'codex' });
        expect(await byId('codex')).toMatchObject({ state: 'working', detail: expect.stringMatching(/^the check after an edit last ran /) });
    });

    it('calls out the old hook that checked nothing', async () => {
        write('.claude/settings.json', 'rigour hooks check --files "$TOOL_INPUT_file_path"');
        expect(await byId('edit')).toMatchObject({ state: 'broken', fix: 'rigour setup --team' }); // a committed install: only --team rewrites it
    });

    it('says when the agent hooks or the MCP server run another Rigour than the one installed', async () => {
        const version = async () => (await checkRepoSetup(cwd, now, [], '6.13.0')).find(c => c.id === 'version');
        expect(await version()).toBeUndefined(); // nothing pins a version: nothing to say
        write('.claude/settings.json', JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'npx --yes @rigour-labs/cli@6.13.0 hooks stop --tool claude' }] }] } }));
        write('.mcp.json', JSON.stringify({ mcpServers: { rigour: { command: 'npx', args: ['-y', '@rigour-labs/mcp@6.13.0'] } } }));
        expect(await version()).toMatchObject({ state: 'working', detail: '6.13.0' });
        write('.claude/settings.json', JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'npx --yes @rigour-labs/cli@6.12.4 hooks stop --tool claude' }] }] } }));
        write('.mcp.json', JSON.stringify({ mcpServers: { rigour: { command: 'npx', args: ['-y', '@rigour-labs/mcp@6'] } } }));
        expect(await version()).toMatchObject({ state: 'broken', detail: 'hooks run 6.12.4, the MCP server floats on @6; installed is 6.13.0', fix: 'rigour setup --team' }); // the project's own hooks
        // An old shell wrapper is called out even at the installed version.
        write('.claude/settings.json', JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ command: `sh -c 'payload=$(cat); case "$payload" in *git*push*) printf "%s" "$payload" | npx --yes @rigour-labs/cli@6.13.0 hooks push --stdin ;; esac'` }] }] } }));
        write('.mcp.json', JSON.stringify({ mcpServers: { rigour: { command: 'npx', args: ['-y', '@rigour-labs/mcp@6.13.0'] } } }));
        expect(await version()).toMatchObject({ state: 'broken', detail: 'hooks run through a shell wrapper PowerShell cannot run; installed is 6.13.0' });
    });

    it("flags a stale pin in Cline's hook scripts too", async () => {
        write('.clinerules/hooks/PostToolUse', '#!/usr/bin/env node\n// hook for Rigour\nrun("npx --yes @rigour-labs/cli@6.0.3 hooks check --files x");\n');
        expect((await checkRepoSetup(cwd, now, [], '7.0.1')).find(c => c.id === 'version')).toMatchObject({ state: 'broken', detail: 'hooks run 6.0.3; installed is 7.0.1' });
    });

    it('finds the PR workflow and reports what is missing', async () => {
        expect((await byId('pr')).state).toBe('missing');
        expect((await byId('config')).state).toBe('missing');
        write('.github/workflows/review.yml', 'steps:\n  - uses: rigour-labs/rigour@v6\n');
        expect(await byId('pr')).toMatchObject({ state: 'set up', detail: '.github/workflows/review.yml' });
    });

    it('counts what agents did in every worktree of the repository', async () => {
        const git = (...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
        git('init', '-q', '-b', 'main');
        git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
        const tree = path.join(cwd, 'wt');
        git('worktree', 'add', '-q', tree);
        write('.claude/settings.json', 'rigour hooks check --stdin; rigour hooks stop --tool claude');
        fs.mkdirSync(path.join(tree, '.rigour'));
        fs.writeFileSync(path.join(tree, '.rigour', 'events.jsonl'), JSON.stringify({ type: 'stop_review', timestamp: '2026-10-09T11:00:00Z' }) + '\n');
        expect(await byId('stop')).toMatchObject({ state: 'working', detail: '1 finish check this week · last 1 h ago' });
    });

    it("counts the MCP server's tool calls, not the CLI's own events", async () => {
        write('.rigour/events.jsonl', JSON.stringify({ type: 'tool_call', tool: 'rigour_init', timestamp: '2026-10-09T11:00:00Z' }) + '\n');
        expect((await checkRepoSetup(cwd, now, [])).find(c => c.id === 'mcp')!.state).toBe('missing');
        const call = { toolName: 'rigour_review', cacheStatus: 'none' as const, candidateTokens: 0, returnedTokens: 0, createdAt: Date.parse('2026-10-09T11:30:00Z') };
        expect((await checkRepoSetup(cwd, now, [call])).find(c => c.id === 'mcp')).toMatchObject({ state: 'working', detail: '1 tool call this week · last 30 min ago' });
    });

    it("says when a user-level MCP server named rigour is not Rigour's", async () => {
        const home = process.env.RIGOUR_AGENT_HOME!;
        fs.mkdirSync(home, { recursive: true });
        {
            fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { rigour: { command: 'node', args: ['/opt/rigor-metrics/server.js'] } } }));
            expect(await byId('mcp')).toMatchObject({ state: 'broken', detail: "Claude Code: a user-level MCP server named rigour exists and is not Rigour's; rename it, then run rigour setup again" });
            fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { rigour: { command: 'npx', args: ['-y', '@rigour-labs/mcp@7.0.0'] } } }));
            expect((await byId('mcp')).state).not.toBe('broken');
            // Both agents' servers hold the name: one run names both, so fixing one does not reveal the other next time.
            fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { rigour: { command: 'node', args: ['/opt/rigor-metrics/server.js'] } } }));
            fs.mkdirSync(path.join(home, '.cursor'), { recursive: true });
            fs.writeFileSync(path.join(home, '.cursor/mcp.json'), JSON.stringify({ mcpServers: { rigour: { command: 'python', args: ['-m', 'rigor_metrics'] } } }));
            expect(await byId('mcp')).toMatchObject({ state: 'broken', detail: "Claude Code and Cursor: a user-level MCP server named rigour exists and is not Rigour's; rename it, then run rigour setup again" });
        }
    });
});

describe("doctor's version check and the push-gate line", () => {
    const gitInit = () => { for (const args of [['init', '-q', '-b', 'main'], ['config', 'core.hooksPath', '.husky/_']]) execFileSync('git', ['-C', cwd, ...args]); };
    const version = async () => (await checkRepoSetup(cwd, now, [], '7.0.5')).find(c => c.id === 'version');
    const gate = (pin: string) => `#!/bin/sh\nnpm test\n\nnpx --yes @rigour-labs/cli@${pin} hooks push --git "$@" || exit $?\n`;

    it('flags a tracked husky line pinned to another version, with setup --team as the fix', async () => {
        gitInit();
        write('.claude/settings.json', JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'npx --yes @rigour-labs/cli@7.0.5 hooks stop --tool claude' }] }] } }));
        write('.husky/pre-push', gate('7.0.2'));
        expect(await version()).toMatchObject({ state: 'broken', detail: `the push gate in ${path.join('.husky', 'pre-push')} runs 7.0.2; installed is 7.0.5`, fix: 'rigour setup --team' });
        write('.husky/pre-push', gate('7.0.5'));
        expect(await version()).toMatchObject({ state: 'working', detail: '7.0.5' });
    });

    it('counts the line even when nothing else pins a version, and gives a personal install the line to paste', async () => {
        gitInit();
        write('.husky/pre-push', gate('7.0.2'));
        write('.git/rigour-enabled', '');
        const personal = (await checkRepoSetup(cwd, now, [], '7.0.5')).find(c => c.id === 'version');
        expect(personal?.state).toBe('broken');
        expect(personal?.detail).toContain('runs 7.0.2');
        expect(personal?.fix).toBe(`in ${path.join('.husky', 'pre-push')} replace Rigour's line with: npx --yes @rigour-labs/cli@7.0.5 hooks push --git "$@" || exit $?`);
    });

    it('gives a tracked script setup --team even when no agent config names Rigour, and git\'s own hook plain setup', async () => {
        gitInit();
        write('.husky/pre-push', gate('7.0.2'));
        expect(await version()).toMatchObject({ state: 'broken', fix: 'rigour setup --team' });
        execFileSync('git', ['-C', cwd, 'config', 'core.hooksPath', '.git/hooks']);
        write('.git/hooks/pre-push', gate('7.0.2'));
        expect(await version()).toMatchObject({ state: 'broken', detail: expect.stringContaining('runs 7.0.2'), fix: 'rigour setup' });
    });
});

describe('whether every hook finds the Rigour it runs (doctor)', () => {
    const hook = (command: string) => JSON.stringify({ hooks: { PostToolUse: [{ hooks: [{ command: `${command} hooks check --stdin` }] }] } });
    /** doctor's check, with the project's Claude Code hooks running `command`. */
    const binaryCheck = async (config: string) => {
        write('.claude/settings.json', config);
        return (await checkRepoSetup(cwd, now, [])).find(c => c.id === 'hook-binary');
    };

    it('names a hook that runs an install by a path that is gone (npm uninstall -g, an nvm switch)', async () => {
        const gone = path.join(cwd, 'old-node', 'lib', 'node_modules', '@rigour-labs', 'cli', 'dist', 'bin.js');
        expect(await binaryCheck(hook(`node ${gone}`))).toMatchObject({ state: 'broken', detail: expect.stringContaining(`hooks run ${gone}, which is gone`), fix: 'rigour setup --team' }); // a committed install
        write('bin.js', '');
        expect(await binaryCheck(hook(`node ${path.join(cwd, 'bin.js')}`))).toMatchObject({ state: 'working' });
        expect(await binaryCheck(hook('npx --yes @rigour-labs/cli@7.6.0'))).toBeUndefined(); // no path to lose
    });

    it("names the machine's launcher when it, or the install it names, is gone", async () => {
        const launcher = path.join(cwd, 'home', '.rigour', 'bin', 'rigour.mjs');
        const command = cliCommandLine(machineLoader(launcher)!);
        expect((await binaryCheck(hook(command)))?.detail).toContain("hooks run Rigour's launcher");
        write('home/.rigour/bin/rigour.mjs', launcherScript({ pin: '7.6.0', recorded: path.join(cwd, 'gone', 'bin.js') }));
        expect(await binaryCheck(hook(command))).toMatchObject({ state: 'broken', detail: expect.stringContaining('which is gone (uninstalled, or another Node version is active): hooks fall back to Rigour on PATH, else npx') });
        write('gone/bin.js', '');
        expect(await binaryCheck(hook(command))).toMatchObject({ state: 'working' });
    });

    it('names committed hooks whose launcher this checkout does not have', async () => {
        const command = cliCommandLine(repoLoader());
        expect(await binaryCheck(hook(command))).toMatchObject({ state: 'broken', fix: 'rigour setup --team, then commit .rigour/bin/rigour.mjs' });
        write('.rigour/bin/rigour.mjs', launcherScript({ pin: '7.6.0' }));
        expect(await binaryCheck(hook(command))).toMatchObject({ state: 'working' });
    });

    it('in doctor, says the committed hooks are pinned to the installed version and run it through npx when no copy is installed', async () => {
        execFileSync('git', ['init', '-q'], { cwd });
        write('.claude/settings.json', hook(cliCommandLine(repoLoader())));
        write('.rigour/bin/rigour.mjs', launcherScript({ pin: '7.6.0' }));
        const version = (await checkRepoSetup(cwd, now, [], '7.6.0')).find(c => c.id === 'version')!;
        expect(version.name).toBe('Agent hooks and tools are pinned to the installed version');
        expect(version.name).not.toContain('run the installed Rigour');
        expect(version).toMatchObject({ state: 'working', detail: expect.stringContaining('the committed hooks run it through npx (a download when not cached)') });
        write('node_modules/@rigour-labs/cli/package.json', JSON.stringify({ version: '7.6.0' }));
        write('node_modules/@rigour-labs/cli/dist/bin.js', '');
        expect((await checkRepoSetup(cwd, now, [], '7.6.0')).find(c => c.id === 'version')).toMatchObject({ state: 'working', detail: '7.6.0' });
        expect((await checkRepoSetup(cwd, now, [], '7.7.0')).find(c => c.id === 'version')).toMatchObject({ state: 'broken', detail: expect.stringContaining('hooks run 7.6.0') });
    });
});
