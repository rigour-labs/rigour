import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { describe, expect, it, vi } from 'vitest';
import { detectInstallKind, doctorCommand, hasVersionShadowing, printRepoSetup } from './doctor.js';
import { machineLauncherPath, writeLauncher } from './launcher.js';

describe('doctor helpers', () => {
    it('classifies Homebrew paths', () => {
        expect(detectInstallKind('/opt/homebrew/bin/rigour')).toBe('homebrew');
        expect(detectInstallKind('/usr/local/bin/rigour')).toBe('homebrew');
        expect(detectInstallKind('/opt/homebrew/Cellar/rigour/4.0.5/bin/rigour')).toBe('homebrew');
    });

    it('classifies npm/global node_modules paths', () => {
        expect(detectInstallKind('/opt/homebrew/lib/node_modules/@rigour-labs/cli/dist/cli.js')).toBe('npm');
        expect(detectInstallKind('/Users/test/.nvm/versions/node/v22.0.0/lib/node_modules/@rigour-labs/cli/dist/cli.js')).toBe('npm');
    });

    it('returns unknown for unrelated paths', () => {
        expect(detectInstallKind('/usr/bin/rigour')).toBe('unknown');
    });

    it('detects version shadowing only when versions differ', () => {
        expect(hasVersionShadowing(['4.0.5', '4.0.5'])).toBe(false);
        expect(hasVersionShadowing(['4.0.5', '2.0.0'])).toBe(true);
    });
});

describe('rigour doctor and a RIGOUR_HOME ending in .rigour', () => {
    it('names the state an earlier version wrote one level deeper, and how to move it', async () => {
        const set = process.env.RIGOUR_HOME;
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-home-'));
        try {
            process.env.RIGOUR_HOME = path.join(home, '.rigour');
            fs.mkdirSync(path.join(home, '.rigour', '.rigour'), { recursive: true });
            fs.writeFileSync(path.join(home, '.rigour', '.rigour', 'telemetry.json'), '{}');
            // A rigour on PATH that only prints a version, so doctor runs to its end.
            const bin = path.join(home, 'bin');
            fs.mkdirSync(bin);
            fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'rigour.cmd' : 'rigour'), process.platform === 'win32' ? '@echo 6.11.0\r\n' : '#!/bin/sh\necho 6.11.0\n', { mode: 0o755 });
            vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`);
            vi.stubEnv('RIGOUR_AGENT_HOME', home); // the user-level agent configs: never the real ones
            const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
            expect(await doctorCommand({}, home)).toBe(0);
            const printed = out.mock.calls.flat().join('\n');
            expect(printed).not.toContain('✘');
            expect(printed).toContain(`Rigour home: ${path.join(home, '.rigour', '.rigour')}`);
            expect(printed).toContain('written by an earlier version');
        } finally {
            vi.restoreAllMocks();
            vi.unstubAllEnvs();
            if (set === undefined) delete process.env.RIGOUR_HOME; else process.env.RIGOUR_HOME = set;
            fs.rmSync(home, { recursive: true, force: true });
        }
    }, 60_000);
});

describe('rigour doctor --merge-state', () => {
    it('is a dry run by default that names what moves and the rigour.db caveat, and --yes does it', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-state-'));
        const outer = path.join(root, '.rigour');
        const live = path.join(outer, '.rigour');
        fs.mkdirSync(path.join(outer, 'models'), { recursive: true });
        fs.writeFileSync(path.join(outer, 'models', 'lite.gguf'), 'old');
        fs.writeFileSync(path.join(outer, 'rigour.db'), 'old');
        fs.mkdirSync(live, { recursive: true });
        fs.writeFileSync(path.join(live, 'rigour.db'), 'live');
        const saved = process.env.RIGOUR_HOME;
        process.env.RIGOUR_HOME = outer;
        const log = vi.spyOn(console, 'log').mockImplementation(() => { });
        try {
            await doctorCommand({ mergeState: true });
            const printed = log.mock.calls.map(call => String(call[0])).join('\n');
            expect(printed).toContain('move   models into the live directory');
            expect(printed).toContain('not merged row by row');
            expect(printed).toContain('Nothing changed (a dry run)');
            expect(fs.existsSync(path.join(outer, 'models'))).toBe(true);
            await doctorCommand({ mergeState: true, yes: true });
            expect(fs.existsSync(path.join(live, 'models', 'lite.gguf'))).toBe(true);
            expect(fs.readFileSync(path.join(live, 'rigour.db'), 'utf8')).toBe('live');
        } finally {
            log.mockRestore();
            if (saved === undefined) delete process.env.RIGOUR_HOME; else process.env.RIGOUR_HOME = saved;
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});

describe('rigour doctor and a committed block opt-in', () => {
    const run = async (yml: string) => {
        const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-optin-'));
        vi.stubEnv('RIGOUR_AGENT_HOME', cwd); // the user-level agent configs: never the real ones
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const exitCode = process.exitCode;
        try {
            fs.writeFileSync(path.join(cwd, 'rigour.yml'), yml);
            await printRepoSetup(cwd);
            expect(process.exitCode).toBe(exitCode);
            return log.mock.calls.flat().join('\n');
        } finally {
            vi.restoreAllMocks();
            vi.unstubAllEnvs();
            fs.rmSync(cwd, { recursive: true, force: true });
        }
    };

    it('shows block_security_deprecated: true as information, not a failure', async () => {
        const printed = await run('version: 1\ngates:\n  deprecated_apis:\n    block_security_deprecated: true\n');
        expect(printed).toContain('○');
        expect(printed).toContain('deprecated_apis: blocks proven deprecated security APIs (set in rigour.yml; remove the line to make it a note)');
        expect(printed).not.toContain('✘');
    });

    it('warns about a gates.environment.tools key that is not a bare command, naming it', async () => {
        const printed = await run("version: 1\ngates:\n  environment:\n    tools:\n      ./scripts/check.sh: '>=1.0.0'\n      node: '>=18'\n");
        expect(printed).toContain("⚠");
        expect(printed).toContain("gates.environment.tools: './scripts/check.sh' is not a bare command name (like node or ruff), so the environment check never runs it");
        expect(printed).not.toContain("'node' is not");
    });

    it('warns when review.trusted_bots names a login every workflow posts as', async () => {
        const printed = await run('version: 1\nreview:\n  trusted_bots:\n    - login: github-actions[bot]\n');
        expect(printed).toContain('⚠');
        expect(printed).toContain('review.trusted_bots lists github-actions[bot], a login every workflow posts as');
        expect(await run('version: 1\nreview:\n  trusted_bots:\n    - login: acme-review[bot]\n')).not.toContain('review.trusted_bots lists');
    });

    it('calls the learning workflows optional when absent, never missing', async () => {
        const printed = await run('version: 1\n');
        expect(printed).toContain('Learns when a pull request merges: Not set up (optional)');
        expect(printed).toContain('Sweeps outcomes nightly: Not set up (optional)');
        expect(printed).toContain('add: rigour setup --github');
    });

    it('prints no opt-in line without the key', async () => {
        const printed = await run('version: 1\ngates:\n  deprecated_apis:\n    enabled: true\n');
        expect(printed).not.toContain('deprecated_apis: blocks');
        expect(printed).not.toContain('✘');
    });
});

describe('rigour doctor exit code', () => {
    it('counts each failed check (a ✘ line) and says how many failed, so the command exits non-zero', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-fail-'));
        try {
            // rigour.yml from a blocking preset that predates gates.security.block: a ✘ migration line.
            fs.writeFileSync(path.join(home, 'rigour.yml'), 'version: 1\npreset: fintech\n');
            const bin = path.join(home, 'bin');
            fs.mkdirSync(bin);
            fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'rigour.cmd' : 'rigour'), process.platform === 'win32' ? '@echo 6.11.0\r\n' : '#!/bin/sh\necho 6.11.0\n', { mode: 0o755 });
            vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`);
            vi.stubEnv('RIGOUR_AGENT_HOME', home);
            const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
            expect(await printRepoSetup(home)).toBe(1);
            out.mockClear();
            const failed = await doctorCommand({}, home);
            const printed = out.mock.calls.flat().join('\n');
            expect(failed).toBeGreaterThanOrEqual(1);
            expect(printed).toContain('✘');
            expect(printed).toContain(`${failed} check${failed === 1 ? '' : 's'} failed`);
        } finally {
            vi.restoreAllMocks();
            vi.unstubAllEnvs();
            fs.rmSync(home, { recursive: true, force: true });
        }
    }, 60_000);

    it('names rigour setup, the command that installs it, when a repository has no git pre-push hook', async () => {
        const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-push-'));
        try {
            execFileSync('git', ['init', '-q'], { cwd: repo });
            const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
            await doctorCommand({}, repo);
            const printed = out.mock.calls.flat().join('\n');
            expect(printed).toContain('No git pre-push hook: only agents with Rigour hooks are gated. Run: rigour setup');
            expect(printed).not.toContain('hooks init');
        } finally {
            vi.restoreAllMocks();
            fs.rmSync(repo, { recursive: true, force: true });
        }
    }, 60_000);
});

describe('rigour doctor without rigour on PATH', () => {
    const exe = (name: string) => (process.platform === 'win32' ? `${name}.cmd` : name);
    /** PATH without any npx or rigour on it (git and the rest stay), plus `extra` first. */
    const pathWithout = (extra: string) => [extra, ...(process.env.PATH ?? '').split(path.delimiter)
        .filter(dir => dir && !['npx', 'rigour'].some(name => fs.existsSync(path.join(dir, exe(name)))))].join(path.delimiter);

    async function doctorIn(setup: (root: string, bin: string) => void): Promise<{ failed: number; printed: string }> {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-path-'));
        try {
            const repo = path.join(root, 'repo');
            const bin = path.join(root, 'bin');
            fs.mkdirSync(repo);
            fs.mkdirSync(bin);
            execFileSync('git', ['init', '-q'], { cwd: repo });
            vi.stubEnv('RIGOUR_HOME', path.join(root, 'home'));
            vi.stubEnv('RIGOUR_AGENT_HOME', root);
            setup(root, bin);
            vi.stubEnv('PATH', pathWithout(bin));
            const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
            const failed = await doctorCommand({}, repo);
            return { failed, printed: out.mock.calls.flat().join('\n') };
        } finally {
            vi.restoreAllMocks();
            vi.unstubAllEnvs();
            fs.rmSync(root, { recursive: true, force: true });
        }
    }

    it('fails the check only when nothing can run Rigour', async () => {
        const { failed, printed } = await doctorIn(() => undefined);
        expect(printed).toContain('✘ rigour not found in PATH, and nothing else here can run it');
        expect(failed).toBe(1);
    }, 60_000);

    it('warns, and fails nothing, when npx can run it', async () => {
        const { failed, printed } = await doctorIn((_root, bin) => {
            fs.writeFileSync(path.join(bin, exe('npx')), process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', { mode: 0o755 });
        });
        expect(printed).toContain('⚠ rigour is not on PATH; Rigour still runs through npx @rigour-labs/cli.');
        expect(printed).not.toContain('✘');
        expect(failed).toBe(0);
    }, 60_000);

    it("warns, and fails nothing, when the hooks' launcher names an install that is there", async () => {
        const { failed, printed } = await doctorIn(root => {
            const installed = path.join(root, 'cli', 'dist', 'bin.js');
            fs.mkdirSync(path.dirname(installed), { recursive: true });
            fs.writeFileSync(installed, '');
            writeLauncher(machineLauncherPath(), { pin: '1.0.0', recorded: installed });
        });
        expect(printed).toContain("⚠ rigour is not on PATH; Rigour still runs through the hooks' launcher");
        expect(failed).toBe(0);
    }, 60_000);
});
