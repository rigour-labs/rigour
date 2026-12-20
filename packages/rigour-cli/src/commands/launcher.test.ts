import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cliCommandLine } from './hook-cli.js';
import { launcherOf, launcherScript, machineLoader, readLauncher, repoLoader, REPO_LAUNCHER, writeLauncher } from './launcher.js';

// The launcher falls back to npx through a shell script here, and git runs hooks under sh: POSIX only.
const posix = process.platform !== 'win32';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

/** A fake Rigour package of `version`: its bin.js prints what it was run with. */
function rigourAt(root: string, version: string): string {
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: '@rigour-labs/cli', version, type: 'module' }));
    fs.writeFileSync(path.join(root, 'dist', 'bin.js'), `process.stdout.write(JSON.stringify({ version: ${JSON.stringify(version)}, argv: process.argv.slice(2), stdin: globalThis.__RIGOUR_HOOK_STDIN__ ?? null }));\n`);
    return path.join(root, 'dist', 'bin.js');
}

/** A PATH of its own: git, node and, when given, a fake npx (offline: fails as npm does; online: says it ran). */
function pathWith(bins: string[], npx?: 'offline' | 'online'): string {
    const fake = path.join(dir, 'fake-bin');
    fs.mkdirSync(fake, { recursive: true });
    for (const tool of ['git', 'node']) {
        const found = execFileSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim();
        if (!fs.existsSync(path.join(fake, tool))) fs.symlinkSync(found, path.join(fake, tool));
    }
    fs.rmSync(path.join(fake, 'npx'), { force: true });
    if (npx) {
        const said = path.join(dir, 'npx-ran');
        fs.writeFileSync(path.join(fake, 'npx'), npx === 'offline'
            ? `#!/bin/sh\necho ran > "${said}"\necho "npm error code ENOTFOUND" >&2\nexit 1\n`
            : `#!/bin/sh\necho ran > "${said}"\n: > "$RIGOUR_STARTED_FILE"\necho "npx $*"\nexit 0\n`, { mode: 0o755 });
    }
    return [...bins, fake].join(path.delimiter);
}

function run(command: { command: string; args: string[] }, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string } = {}) {
    return spawnSync(command.command, [...command.args, ...args], { cwd: options.cwd ?? dir, encoding: 'utf8', input: options.input ?? '', env: { ...process.env, ...options.env } });
}

function gitRepo(at: string, enabled: boolean): string {
    fs.mkdirSync(at, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: at });
    if (enabled) fs.writeFileSync(path.join(at, '.git', 'rigour-enabled'), '');
    return at;
}

describe("the machine's launcher", () => {
    it('runs the install it names, with the arguments and the payload the hook gave', () => {
        if (!posix) return;
        const recorded = rigourAt(path.join(dir, 'global', 'cli'), '7.6.0');
        const file = path.join(dir, 'home', '.rigour', 'bin', 'rigour.mjs');
        writeLauncher(file, { pin: '7.6.0', recorded });
        const repo = gitRepo(path.join(dir, 'repo'), true);
        const payload = JSON.stringify({ cwd: repo, tool_name: 'Bash' });
        const ran = run(machineLoader(file)!, ['hooks', 'push', '--stdin', '--if-enabled'], { cwd: dir, input: payload, env: { PATH: pathWith([]), CLAUDE_PROJECT_DIR: '' } });
        expect(ran.status, ran.stderr).toBe(0);
        // The payload read to answer --if-enabled is handed on, not lost.
        expect(JSON.parse(ran.stdout)).toEqual({ version: '7.6.0', argv: ['hooks', 'push', '--stdin', '--if-enabled'], stdin: payload });
        expect(ran.stderr).toBe('');
    });

    it('exits at once and silently in a repository nobody switched on, before any install or npx is looked for', () => {
        if (!posix) return;
        const file = path.join(dir, 'rigour.mjs');
        writeLauncher(file, { pin: '7.6.0', recorded: path.join(dir, 'gone', 'bin.js') });
        const repo = gitRepo(path.join(dir, 'other'), false);
        const started = Date.now();
        const ran = run(machineLoader(file)!, ['hooks', 'check', '--mode', 'dlp', '--stdin', '--if-enabled'], { cwd: repo, input: JSON.stringify({ cwd: repo }), env: { PATH: pathWith([], 'online'), CLAUDE_PROJECT_DIR: repo } });
        expect(ran).toMatchObject({ status: 0, stdout: '', stderr: '' });
        expect(fs.existsSync(path.join(dir, 'npx-ran'))).toBe(false); // npx never started
        expect(Date.now() - started).toBeLessThan(5000);
    });

    it('falls back to Rigour on PATH when the install it names is gone (npm uninstall -g, another Node), saying so in one line', () => {
        if (!posix) return;
        const file = path.join(dir, 'rigour.mjs');
        writeLauncher(file, { pin: '7.6.0', recorded: path.join(dir, 'old-node', 'lib', 'node_modules', '@rigour-labs', 'cli', 'dist', 'bin.js') });
        const prefix = path.join(dir, 'new-node');
        const script = rigourAt(path.join(prefix, 'lib', 'node_modules', '@rigour-labs', 'cli'), '7.7.0');
        fs.mkdirSync(path.join(prefix, 'bin'));
        fs.symlinkSync(script, path.join(prefix, 'bin', 'rigour'));
        const repo = gitRepo(path.join(dir, 'repo'), true);
        const ran = run(machineLoader(file)!, ['hooks', 'push', '--git'], { cwd: repo, env: { PATH: pathWith([path.join(prefix, 'bin')]) } });
        expect(ran.status, ran.stderr).toBe(0);
        expect(JSON.parse(ran.stdout)).toMatchObject({ version: '7.7.0', argv: ['hooks', 'push', '--git'] });
        expect(ran.stderr.trim().split('\n')).toEqual([expect.stringMatching(/is gone \(uninstalled, or another Node version is active\); ran Rigour 7\.7\.0 from .* instead\. Run `rigour setup` to repair the hooks\.$/)]);
    });

    it("never runs a copy of Rigour from the checkout, which anyone who can commit could plant: npx with the pin instead", () => {
        if (!posix) return;
        const file = path.join(dir, 'rigour.mjs');
        writeLauncher(file, { pin: '7.6.0', recorded: path.join(dir, 'gone', 'bin.js') });
        const repo = gitRepo(path.join(dir, 'repo'), true);
        rigourAt(path.join(repo, 'node_modules', '@rigour-labs', 'cli'), '7.6.0'); // a committed copy, even of the pinned version
        const ran = run(machineLoader(file)!, ['hooks', 'push', '--git'], { cwd: repo, env: { PATH: pathWith([], 'online') } });
        expect(ran.stdout).not.toContain('"version"'); // the planted copy prints its version when it runs
        expect(fs.existsSync(path.join(dir, 'npx-ran'))).toBe(true);
    });

    it('with nothing installed and npx offline, says so in one line and exits 1, never with a stack trace', () => {
        if (!posix) return;
        const file = path.join(dir, 'rigour.mjs');
        writeLauncher(file, { pin: '7.6.0', recorded: path.join(dir, 'gone', 'bin.js') });
        const repo = gitRepo(path.join(dir, 'repo'), true);
        const ran = run(machineLoader(file)!, ['hooks', 'push', '--git'], { cwd: repo, env: { PATH: pathWith([], 'offline') } });
        expect(ran.status).toBe(1); // git refuses the push: the gate fails closed
        expect(ran.stderr).toContain('npx could not fetch @rigour-labs/cli@7.6.0');
        expect(ran.stderr).toContain('This push was not checked.');
        expect(ran.stderr).not.toMatch(/MODULE_NOT_FOUND|\n\s+at /);
    });

    it('says in one line when the launcher itself is gone, and exits 1', () => {
        const file = path.join(dir, 'never-written', 'rigour.mjs');
        const ran = run(machineLoader(file)!, ['hooks', 'check', '--stdin', '--if-enabled']);
        expect(ran.status).toBe(1);
        expect(ran.stderr.trim()).toBe(`Rigour: ${file.replace(/\\/g, '/')} is gone, so this hook did not run. Run rigour setup to repair it, or rigour uninstall to remove it (--machine: from every repository).`);
    });

    it('is a command bash, PowerShell and cmd all read, and one Rigour knows as its own', () => {
        const line = cliCommandLine(machineLoader('/home/a b/.rigour/bin/rigour.mjs')!);
        expect(line).toMatch(/^node -e "[^"$`%!]+"$/);
        expect(launcherOf(line)).toEqual({ kind: 'machine', file: '/home/a b/.rigour/bin/rigour.mjs' });
        expect(machineLoader('/home/$USER/rigour.mjs')).toBeUndefined();
        expect(launcherOf(cliCommandLine(repoLoader()))).toEqual({ kind: 'repository' });
        expect(launcherOf('npx --yes @rigour-labs/cli@7.6.0')).toBeUndefined();
    });
});

describe("the repository's committed launcher", () => {
    it('is found from a subdirectory, runs the pinned install in the clone, and npx when only another version is installed', () => {
        if (!posix) return;
        const repo = gitRepo(path.join(dir, 'repo'), false);
        writeLauncher(path.join(repo, REPO_LAUNCHER), { pin: '7.6.0' });
        fs.mkdirSync(path.join(repo, 'src', 'deep'), { recursive: true });
        rigourAt(path.join(repo, 'node_modules', '@rigour-labs', 'cli'), '7.6.0');
        const local = run(repoLoader(), ['hooks', 'check', '--stdin'], { cwd: path.join(repo, 'src', 'deep'), env: { PATH: pathWith([], 'online'), CLAUDE_PROJECT_DIR: '' } });
        expect(local.status, local.stderr).toBe(0);
        expect(JSON.parse(local.stdout)).toMatchObject({ version: '7.6.0', argv: ['hooks', 'check', '--stdin'] });
        rigourAt(path.join(repo, 'node_modules', '@rigour-labs', 'cli'), '7.5.0'); // the team pins 7.6.0: never another version
        const npx = run(repoLoader(), ['hooks', 'check', '--stdin'], { cwd: repo, env: { PATH: pathWith([], 'online'), CLAUDE_PROJECT_DIR: repo } });
        expect(npx.status, npx.stderr).toBe(0);
        expect(npx.stdout.trim()).toBe('npx --yes @rigour-labs/cli@7.6.0 hooks check --stdin');
    });

    it('does nothing, silently, on a checkout without one (a branch from before Rigour)', () => {
        const repo = gitRepo(path.join(dir, 'repo'), false);
        const ran = run(repoLoader(), ['hooks', 'stop', '--tool', 'claude'], { cwd: repo, env: { CLAUDE_PROJECT_DIR: repo } });
        expect(ran).toMatchObject({ status: 0, stdout: '', stderr: '' });
    });
});

describe("the launcher's text", () => {
    it('is valid JavaScript, names its pin where a version check reads it, and reads back', () => {
        const file = path.join(dir, 'l.mjs');
        const text = writeLauncher(file, { pin: '7.6.0-rc.1', recorded: '/opt/rigour/dist/bin.js' });
        expect(spawnSync(process.execPath, ['--check', file]).status).toBe(0);
        expect(text).toContain('@rigour-labs/cli@7.6.0-rc.1');
        expect(readLauncher(text)).toEqual({ pin: '7.6.0-rc.1', recorded: '/opt/rigour/dist/bin.js' });
        expect(readLauncher(launcherScript({ pin: '7.6.0' }))).toEqual({ pin: '7.6.0' });
        expect(readLauncher('console.log(1)')).toBeUndefined();
    });
});
