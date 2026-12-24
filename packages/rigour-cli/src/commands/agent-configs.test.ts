/** What setup writes into the configs a person already has, for every agent, comes out again leaving each as it was, to the byte. */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installedAgents } from './agent-home.js';
import { installMachineHooks } from './hooks.js';
import { enableHere, registerUserMcp } from './personal.js';
import { resolveMCPServerConfig } from './init.js';
import { setupCommand } from './setup.js';
import { uninstall } from './uninstall.js';

const OWN_HOOK = '{"type":"command","command":"say done"}';
/** Each in a style of its own: on one line, with tabs, with Windows line ends, with no line break at the end. */
const PERSONS: Record<string, string> = {
    '.claude/settings.json': `{"permissions":{"allow":["Bash(ls)"]},"env":{"FOO":"1"},"hooks":{"Stop":[{"hooks":[${OWN_HOOK}]}]}}`,
    '.codex/hooks.json': `{\r\n    "hooks": {\r\n        "Stop": [ { "hooks": [ ${OWN_HOOK} ] } ]\r\n    }\r\n}\r\n`,
    '.codex/config.toml': 'model = "gpt-5.6"\n\n[projects."/work/app"]\ntrust_level = "trusted"',
    '.cursor/hooks.json': `{\n\t"version": 1,\n\t"hooks": { "stop": [ { "command": "say done" } ] }\n}\n`,
    '.cursor/mcp.json': '{ "mcpServers": { "docs": { "command": "docs-mcp" } } }\n',
};

let root: string;
let repo: string;
const saved = { ...process.env };
const put = (base: string) => {
    for (const [rel, text] of Object.entries(PERSONS)) {
        fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
        fs.writeFileSync(path.join(base, rel), text);
    }
};
const read = (base: string) => Object.fromEntries(Object.keys(PERSONS).map(rel => [rel, fs.readFileSync(path.join(base, rel), 'utf8')]));

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-configs-'));
    repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    fs.mkdirSync(path.join(root, 'home'));
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
    Object.assign(process.env, { RIGOUR_HOME: path.join(root, 'home'), RIGOUR_AGENT_HOME: path.join(root, 'home') });
    delete process.env.CODEX_HOME;
    for (const method of ['log', 'error', 'warn'] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
});
afterEach(() => {
    process.env = { ...saved };
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("a person's own agent configs", () => {
    it('are as they were after a machine install and its uninstall', async () => {
        const home = path.join(root, 'home');
        put(home);
        enableHere(repo);
        await installMachineHooks({ block: true, dlp: true, brief: true });
        expect(registerUserMcp(resolveMCPServerConfig())).toMatchObject({ codex: 'added', cursor: 'added' });
        for (const [rel, text] of Object.entries(read(home))) {
            expect(text, rel).toMatch(/rigour/i);
            expect(text, rel).toMatch(rel.endsWith('hooks.json') || rel.endsWith('settings.json') ? /say done/ : /docs-mcp|trust_level/);
        }
        // A second setup changes nothing it already wrote.
        const once = read(home);
        await installMachineHooks({ block: true, dlp: true, brief: true });
        registerUserMcp(resolveMCPServerConfig());
        expect(read(home)).toEqual(once);
        uninstall(repo, { machine: true });
        expect(read(home)).toEqual(PERSONS);
    });

    it('are as they were after a team install and its uninstall', async () => {
        put(repo);
        fs.writeFileSync(path.join(repo, 'rigour.yml'), 'version: 1\n');
        await setupCommand(repo, { team: true, semantic: false });
        for (const [rel, text] of Object.entries(read(repo))) expect(text, rel).toMatch(/rigour/i);
        uninstall(repo);
        expect(read(repo)).toEqual(PERSONS);
    }, 60_000);

    it('keep what the person changed since, and lose only what is Rigour\'s', async () => {
        const home = path.join(root, 'home');
        put(home);
        enableHere(repo);
        await installMachineHooks({ brief: true });
        const file = path.join(home, '.claude/settings.json');
        const changed = JSON.parse(fs.readFileSync(file, 'utf8'));
        changed.env.BAR = '2';
        fs.writeFileSync(file, JSON.stringify(changed));
        uninstall(repo, { machine: true });
        expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ...JSON.parse(PERSONS['.claude/settings.json']), env: { FOO: '1', BAR: '2' } });
    });

    it('that were not there go again with Rigour', async () => {
        const home = path.join(root, 'home');
        for (const dir of ['.codex', '.cursor']) fs.mkdirSync(path.join(home, dir));
        enableHere(repo);
        await installMachineHooks({ brief: true });
        registerUserMcp(resolveMCPServerConfig());
        expect(fs.readdirSync(path.join(home, '.codex')).sort()).toEqual(['config.toml', 'hooks.json']);
        uninstall(repo, { machine: true });
        expect(fs.readdirSync(path.join(home, '.codex'))).toEqual([]);
        expect(fs.readdirSync(path.join(home, '.cursor'))).toEqual([]);
    });
});

describe('where Codex keeps its settings', () => {
    it('is CODEX_HOME where the person moved it', async () => {
        const moved = path.join(root, 'codex elsewhere');
        fs.mkdirSync(moved);
        delete process.env.RIGOUR_AGENT_HOME;
        vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
        process.env.CODEX_HOME = moved;
        expect(installedAgents()).toEqual(['codex']);
        await installMachineHooks({ brief: true });
        expect(fs.readFileSync(path.join(moved, 'hooks.json'), 'utf8')).toContain('hooks run --tool codex');
        uninstall(repo, { machine: true });
        expect(fs.readdirSync(moved)).toEqual([]);
    });
});
