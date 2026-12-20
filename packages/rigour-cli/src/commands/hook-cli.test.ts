import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cliCommandLine, hookCliVersion, localCli, npxCli, runsThroughNpx } from './hook-cli.js';
import { launcherOf, machineLauncherPath, readLauncher } from './launcher.js';

/**
 * The installed script a local hook would run, or undefined when it falls back to npx: the one the machine's launcher
 * names, or (`unsafeHome`: Rigour's home at a path no shell reads the same, so no launcher) the one run by its path.
 */
function installedScript(found: { own?: string; invoked?: string }, repo?: string, unsafeHome?: string): string | undefined {
    const saved = process.env.RIGOUR_HOME;
    if (unsafeHome) process.env.RIGOUR_HOME = unsafeHome;
    try {
        const cli = localCli(repo, found);
        const launcher = launcherOf(cliCommandLine(cli));
        if (launcher?.kind === 'machine') return readLauncher(fs.readFileSync(launcher.file, 'utf8'))?.recorded || undefined;
        return cli.command === 'node' ? cli.args[0] : undefined;
    } finally {
        process.env.RIGOUR_HOME = saved;
    }
}
const slash = (p: string) => p.replace(/\\/g, '/');

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-cli-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

/** A Rigour package of `version` at `root`: package.json and dist/bin.js. */
function rigourAt(root: string, version: string): string {
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: '@rigour-labs/cli', version }));
    fs.writeFileSync(path.join(root, 'dist', 'bin.js'), '');
    return path.join(root, 'dist', 'bin.js');
}

const V = hookCliVersion();

describe('the Rigour a local hook runs', () => {
    it('is the installed one setup ran from, by the bin link it was invoked through when that is the same file', () => {
        const own = rigourAt(path.join(dir, 'lib', 'node_modules', '@rigour-labs', 'cli'), V);
        expect(installedScript({ own })).toBe(slash(own));
        if (process.platform === 'win32') return; // a bin link is a .cmd shim there, never this file
        const link = path.join(dir, 'bin', 'rigour');
        fs.mkdirSync(path.dirname(link));
        fs.symlinkSync(own, link);
        expect(installedScript({ own, invoked: link })).toBe(slash(link)); // stays put across upgrades
        const shim = path.join(dir, 'bin', 'other');
        fs.writeFileSync(shim, '#!/bin/sh\nexec node "$0.js" "$@"\n');
        expect(installedScript({ own, invoked: shim })).toBe(slash(own)); // a shell shim is not node's to run
    });

    it("is never npx's cache, which is cleared at any time, nor a copy in the checkout, which anyone who commits could plant", () => {
        const cached = rigourAt(path.join(dir, '.npm', '_npx', 'abc123', 'node_modules', '@rigour-labs', 'cli'), V);
        const repo = path.join(dir, 'repo');
        // The launcher names none; it looks on PATH, then runs the pinned npx, when a hook runs (launcher.test.ts).
        expect(installedScript({ own: cached }, repo)).toBeUndefined();
        // Without a launcher (Rigour's home at a path no shell reads the same), still never the repository's install.
        const unsafe = path.join(dir, '%HOME%');
        expect(installedScript({ own: cached }, repo, unsafe)).toBeUndefined();
        rigourAt(path.join(repo, 'node_modules', '@rigour-labs', 'cli'), '0.0.1');
        expect(installedScript({ own: cached }, repo, unsafe)).toBeUndefined(); // another version: npx keeps the pin
        rigourAt(path.join(repo, 'node_modules', '@rigour-labs', 'cli'), V);
        expect(installedScript({ own: cached }, repo, unsafe)).toBeUndefined(); // the same version too: npx keeps the pin
    });

    it('is never a path a shell would expand', () => {
        const own = rigourAt(path.join(dir, '$HOME', '@rigour-labs', 'cli'), V);
        expect(installedScript({ own })).toBeUndefined();
    });

    it('is written so bash, PowerShell and cmd all read it', () => {
        expect(cliCommandLine({ command: 'node', args: ['/opt/rigour/dist/bin.js', 'hooks', 'check'] })).toBe('node /opt/rigour/dist/bin.js hooks check');
        expect(cliCommandLine({ command: 'node', args: ['C:/Program Files/rigour/dist/bin.js'] })).toBe('node "C:/Program Files/rigour/dist/bin.js"');
        expect(cliCommandLine(npxCli('7.5.2'))).toBe('npx --yes @rigour-labs/cli@7.5.2');
        expect(runsThroughNpx('npx --yes @rigour-labs/cli@7.5.2')).toBe(true);
        expect(runsThroughNpx('node /opt/rigour/dist/bin.js')).toBe(false);
    });

    it('falls back to npx, pinned, when run from source with no install to find', () => {
        const saved = process.env.RIGOUR_HOME;
        process.env.RIGOUR_HOME = path.join(dir, '$HOME');
        try {
            expect(localCli()).toEqual({ command: 'npx', args: ['--yes', expect.stringMatching(/^@rigour-labs\/cli@\d+\.\d+\.\d+/)] });
        } finally {
            process.env.RIGOUR_HOME = saved;
        }
    });

    it("runs through the machine's launcher, which names the install setup ran from (none from npx's cache)", () => {
        const own = rigourAt(path.join(dir, 'lib', 'node_modules', '@rigour-labs', 'cli'), V);
        const cli = localCli(undefined, { own });
        expect(launcherOf(cliCommandLine(cli))).toEqual({ kind: 'machine', file: slash(machineLauncherPath()) });
        expect(readLauncher(fs.readFileSync(machineLauncherPath(), 'utf8'))).toEqual({ pin: V, recorded: slash(own) });
        const cached = rigourAt(path.join(dir, '.npm', '_npx', 'abc123', 'node_modules', '@rigour-labs', 'cli'), V);
        localCli(undefined, { own: cached });
        expect(readLauncher(fs.readFileSync(machineLauncherPath(), 'utf8'))).toEqual({ pin: V, recorded: '' });
    });
});

describe('the built CLI', () => {
    const builtBin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist/bin.js');

    it("puts the machine's launcher in git's own pre-push hook, and the committed launcher in the hooks a team commits", () => {
        const repo = path.join(dir, 'repo');
        fs.mkdirSync(repo);
        execFileSync('git', ['init', '-q'], { cwd: repo });
        execFileSync('git', ['config', 'core.hooksPath', '.git/hooks'], { cwd: repo });
        const ran = spawnSync(process.execPath, [builtBin, 'hooks', 'init', '--tool', 'claude'], { cwd: repo, encoding: 'utf8', env: { ...process.env, RIGOUR_TELEMETRY: '0' } });
        expect(ran.status, ran.stderr).toBe(0);
        const gate = fs.readFileSync(path.join(repo, '.git/hooks/pre-push'), 'utf8');
        expect(gate).toMatch(/^exec node -e "const s='[^']+rigour\.mjs';[^"]*" hooks push --git "\$@"$/m);
        const machine = launcherOf(gate.split('\n').find(line => line.startsWith('exec '))!.slice(5))!;
        expect(machine.kind).toBe('machine');
        expect(readLauncher(fs.readFileSync((machine as { file: string }).file, 'utf8'))?.recorded).toBe(builtBin.replace(/\\/g, '/'));
        const settings = fs.readFileSync(path.join(repo, '.claude/settings.json'), 'utf8');
        expect(settings).toContain(".rigour','bin','rigour.mjs'");
        expect(settings).not.toContain('npx');
        expect(readLauncher(fs.readFileSync(path.join(repo, '.rigour/bin/rigour.mjs'), 'utf8'))).toEqual({ pin: hookCliVersion() });
    });

    it('answers a machine hook outside a switched-on repository before the rest of Rigour loads', () => {
        // An option the CLI does not know: had the CLI loaded, it would refuse it (exit 1). The guard exits 0 first, silently.
        const ran = spawnSync(process.execPath, [builtBin, 'hooks', 'check', '--mode', 'dlp', '--stdin', '--if-enabled', '--not-an-option'], { cwd: dir, input: JSON.stringify({ cwd: dir, tool_name: 'Read', tool_input: { file_path: 'a' } }), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: dir } });
        expect(ran).toMatchObject({ status: 0, stdout: '', stderr: '' });
    });
});
