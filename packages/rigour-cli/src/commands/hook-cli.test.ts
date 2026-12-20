import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cliCommandLine, installedCliScript, localCli, npxCli, runsThroughNpx } from './hook-cli.js';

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

describe('the Rigour a local hook runs', () => {
    it('is the installed one setup ran from, by the bin link it was invoked through when that is the same file', () => {
        const own = rigourAt(path.join(dir, 'lib', 'node_modules', '@rigour-labs', 'cli'), '7.5.2');
        expect(installedCliScript({ own, version: '7.5.2' })).toBe(own);
        if (process.platform === 'win32') return; // a bin link is a .cmd shim there, never this file
        const link = path.join(dir, 'bin', 'rigour');
        fs.mkdirSync(path.dirname(link));
        fs.symlinkSync(own, link);
        expect(installedCliScript({ own, invoked: link, version: '7.5.2' })).toBe(link); // stays put across upgrades
        const shim = path.join(dir, 'bin', 'other');
        fs.writeFileSync(shim, '#!/bin/sh\nexec node "$0.js" "$@"\n');
        expect(installedCliScript({ own, invoked: shim, version: '7.5.2' })).toBe(own); // a shell shim is not node's to run
    });

    it("is never npx's cache, which is cleared at any time: then the repository's own install of the same version, else none", () => {
        const cached = rigourAt(path.join(dir, '.npm', '_npx', 'abc123', 'node_modules', '@rigour-labs', 'cli'), '7.5.2');
        const repo = path.join(dir, 'repo');
        expect(installedCliScript({ own: cached, repo, version: '7.5.2' })).toBeUndefined();
        rigourAt(path.join(repo, 'node_modules', '@rigour-labs', 'cli'), '7.4.0');
        expect(installedCliScript({ own: cached, repo, version: '7.5.2' })).toBeUndefined(); // another version: npx keeps the pin
        const local = rigourAt(path.join(repo, 'node_modules', '@rigour-labs', 'cli'), '7.5.2');
        expect(installedCliScript({ own: cached, repo, version: '7.5.2' })).toBe(local);
    });

    it('is never a path a shell would expand', () => {
        const own = rigourAt(path.join(dir, '$HOME', '@rigour-labs', 'cli'), '7.5.2');
        expect(installedCliScript({ own, version: '7.5.2' })).toBeUndefined();
    });

    it('is written so bash, PowerShell and cmd all read it', () => {
        expect(cliCommandLine({ command: 'node', args: ['/opt/rigour/dist/bin.js', 'hooks', 'check'] })).toBe('node /opt/rigour/dist/bin.js hooks check');
        expect(cliCommandLine({ command: 'node', args: ['C:/Program Files/rigour/dist/bin.js'] })).toBe('node "C:/Program Files/rigour/dist/bin.js"');
        expect(cliCommandLine(npxCli('7.5.2'))).toBe('npx --yes @rigour-labs/cli@7.5.2');
        expect(runsThroughNpx('npx --yes @rigour-labs/cli@7.5.2')).toBe(true);
        expect(runsThroughNpx('node /opt/rigour/dist/bin.js')).toBe(false);
    });

    it('falls back to npx, pinned, when run from source with no install to find', () => {
        expect(localCli()).toEqual({ command: 'npx', args: ['--yes', expect.stringMatching(/^@rigour-labs\/cli@\d+\.\d+\.\d+/)] });
    });
});

describe('the built CLI', () => {
    const builtBin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist/bin.js');

    it("puts itself, not npx, in git's own pre-push hook, and keeps npx in the hooks a team commits", () => {
        const repo = path.join(dir, 'repo');
        fs.mkdirSync(repo);
        execFileSync('git', ['init', '-q'], { cwd: repo });
        execFileSync('git', ['config', 'core.hooksPath', '.git/hooks'], { cwd: repo });
        const ran = spawnSync(process.execPath, [builtBin, 'hooks', 'init', '--tool', 'claude'], { cwd: repo, encoding: 'utf8', env: { ...process.env, RIGOUR_TELEMETRY: '0' } });
        expect(ran.status, ran.stderr).toBe(0);
        expect(fs.readFileSync(path.join(repo, '.git/hooks/pre-push'), 'utf8')).toContain(`exec node ${builtBin.replace(/\\/g, '/')} hooks push --git "$@"`);
        expect(fs.readFileSync(path.join(repo, '.claude/settings.json'), 'utf8')).toMatch(/npx --yes @rigour-labs\/cli@[0-9.]+ hooks check/);
    });

    it('answers a machine hook outside a switched-on repository before the rest of Rigour loads', () => {
        // An option the CLI does not know: had the CLI loaded, it would refuse it (exit 1). The guard exits 0 first, silently.
        const ran = spawnSync(process.execPath, [builtBin, 'hooks', 'check', '--mode', 'dlp', '--stdin', '--if-enabled', '--not-an-option'], { cwd: dir, input: JSON.stringify({ cwd: dir, tool_name: 'Read', tool_input: { file_path: 'a' } }), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: dir } });
        expect(ran).toMatchObject({ status: 0, stdout: '', stderr: '' });
    });
});
