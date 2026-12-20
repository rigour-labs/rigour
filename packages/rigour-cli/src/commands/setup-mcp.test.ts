import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mcpPackageSpec, resolveMCPServerConfig } from './init.js';
import { registerUserMcp } from './personal.js';
import { setupCommand } from './setup.js';
import { getCliVersion } from '../utils/cli-version.js';

let root: string;
let repo: string;
const saved = { ...process.env };
const mcp = () => JSON.parse(fs.readFileSync(path.join(repo, '.mcp.json'), 'utf8')).mcpServers;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-mcp-'));
    repo = path.join(root, 'repo');
    const home = path.join(root, 'home');
    fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
    fs.mkdirSync(home);
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'rigour.yml'), 'version: 1\n');
    // Every write to a home goes here, and no real Claude CLI runs.
    Object.assign(process.env, { HOME: home, RIGOUR_HOME: home, RIGOUR_AGENT_HOME: home, RIGOUR_CLAUDE_CLI: '/usr/bin/false' });
    vi.spyOn(console, 'log').mockImplementation(() => { });
    vi.spyOn(console, 'error').mockImplementation(() => { });
});
afterEach(() => {
    process.env = { ...saved };
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('rigour setup registers the MCP server', () => {
    it('on a repository that already has rigour.yml (it used to write hooks only)', async () => {
        await setupCommand(repo, { team: true, semantic: false });
        expect(mcp().rigour).toEqual(resolveMCPServerConfig());
    });

    it("re-pins Rigour's own entry and keeps the person's other servers", async () => {
        fs.writeFileSync(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { rigour: { command: 'npx', args: ['-y', '@rigour-labs/mcp@6'] }, db: { command: 'db-mcp', args: [] } } }));
        await setupCommand(repo, { team: true, semantic: false });
        expect(mcp()).toEqual({ rigour: resolveMCPServerConfig(), db: { command: 'db-mcp', args: [] } });
    });

    it("keeps the team's env and other keys on Rigour's entry, and moves only the pin", async () => {
        const env = { RIGOUR_CWD: '.', RIGOUR_MCP_TOOLS: 'core,team,review', RIGOUR_TELEMETRY: '1' };
        fs.writeFileSync(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { rigour: { type: 'stdio', command: 'npx', args: ['-y', '@rigour-labs/mcp@6.13.0'], env, timeout: 30 } } }));
        await setupCommand(repo, { team: true, semantic: false });
        const { command, args } = resolveMCPServerConfig();
        expect(mcp().rigour).toEqual({ type: 'stdio', env, timeout: 30, command, args });
        expect(vi.mocked(console.log).mock.calls.map(call => String(call[0])).join('\n')).toContain('your other settings kept');
    });

    it('leaves an entry the person changed', async () => {
        const own = { command: 'node', args: ['/opt/my-rigour-mcp.js'] };
        fs.writeFileSync(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { rigour: own } }));
        await setupCommand(repo, { team: true, semantic: false });
        expect(mcp().rigour).toEqual(own);
    });

    it('at the same version the hooks pin the CLI to', async () => {
        await setupCommand(repo, { team: true, semantic: false });
        // The committed hooks run the committed launcher, which holds the pin.
        const launcher = fs.readFileSync(path.join(repo, '.rigour/bin/rigour.mjs'), 'utf8');
        const pinned = /@rigour-labs\/cli@(\S+)/.exec(launcher)?.[1];
        expect(pinned).toBe(getCliVersion());
        expect(mcpPackageSpec(getCliVersion())).toBe(`@rigour-labs/mcp@${pinned}`);
    });
});

describe('a personal install', () => {
    /**
     * A Claude CLI that answers `mcp get rigour` with `registered`, and logs every call: a Node script behind the shim npm
     * installs (`claude.cmd` on Windows), so its arguments arrive as they would from the real one on every platform.
     */
    const fakeClaude = (registered: string) => {
        const log = path.join(root, 'calls.log');
        const script = path.join(root, 'claude.js');
        fs.writeFileSync(script, `const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, args.join(' ') + '\\n');
if (args[0] === 'mcp' && args[1] === 'get') console.log(${JSON.stringify(registered)});
`);
        const windows = process.platform === 'win32';
        const shim = path.join(root, windows ? 'claude.cmd' : 'claude');
        fs.writeFileSync(shim, windows ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
        process.env.RIGOUR_CLAUDE_CLI = shim;
        return () => fs.readFileSync(log, 'utf8');
    };
    const server = { command: 'npx', args: ['-y', '@rigour-labs/mcp@6.13.0'] };

    it("moves Rigour's registration at another version to this one", () => {
        const calls = fakeClaude('rigour: npx -y @rigour-labs/mcp@6');
        expect(registerUserMcp(server).claude).toBe('updated');
        expect(calls()).toMatch(/^mcp remove --scope user rigour$/m);
        expect(calls()).toMatch(/^mcp add --scope user rigour -- npx -y @rigour-labs\/mcp@6\.13\.0$/m);
    });

    it('leaves it when it is already this version, and never registers over a server that does not run Rigour', () => {
        const calls = fakeClaude('rigour: npx -y @rigour-labs/mcp@6.13.0');
        expect(registerUserMcp(server).claude).toBe('present');
        fakeClaude('rigour: node /opt/my-rigour-mcp.js'); // the name, held by a command that does not run Rigour's server
        expect(registerUserMcp(server).claude).toBe('taken');
        expect(calls()).not.toMatch(/mcp (add|remove)/);
    });
});

