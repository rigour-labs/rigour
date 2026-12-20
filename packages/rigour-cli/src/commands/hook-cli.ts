/**
 * The command a hook runs Rigour with: always through Rigour's launcher (launcher.ts), so a hook whose install moved
 * falls back (to Rigour on PATH, then npx) with one line instead of failing with a stack trace. A hook only this
 * machine reads (the personal install's agent hooks, git's pre-push in the git directory) runs the machine's launcher,
 * which names the Rigour setup ran from: no download, no registry, so it works offline and starts fast. A hook a team
 * commits (project hook files, a tracked Husky script) runs the repository's committed launcher, which runs the
 * pinned version installed in the clone or on PATH, else `npx --yes @rigour-labs/cli@<version>`.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { machineLauncherPath, machineLoader, repoLoader, writeLauncher } from './launcher.js';

export interface CliCommand { command: string; args: string[] }

/** This CLI's own version, as its package.json says (the version a portable hook pins). */
export function hookCliVersion(): string {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../package.json'), 'utf8')) as { version?: string };
    const version = pkg.version?.trim();
    if (!version || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error('Unable to resolve the installed Rigour CLI version');
    return version;
}

/** `npx --yes @rigour-labs/cli@<version>`: the command a committed hook runs. */
export function npxCli(version = hookCliVersion()): CliCommand {
    return { command: 'npx', args: ['--yes', `@rigour-labs/cli@${version}`] };
}

/** Where npx keeps what it fetched: a cache, cleared at any time, so never a path a hook keeps. */
const NPX_CACHE = /[\\/]_npx[\\/]/;
/** A path every shell (bash, PowerShell, cmd) reads the same, quoted or not: nothing it would expand or split on. */
const SHELL_SAFE = /^[^"$`%!\n\r]+$/;

interface InstalledCliInputs {
    /** This running CLI's own entry script (dist/bin.js), when it exists. */
    own?: string;
    /** The script the person ran (process.argv[1]): kept when it is this CLI by another, stabler name (a global bin link). */
    invoked?: string;
    /** The repository a local hook is for: its own node_modules may install Rigour. */
    repo?: string;
    version: string;
}

/**
 * The entry script of an installed Rigour of this version, or undefined when only npx can run it: the one this process
 * runs from (by the name it was invoked with, when that is the same file), else the repository's own install.
 */
function installedCliScript(inputs: InstalledCliInputs): string | undefined {
    const real = (p: string) => { try { return fs.realpathSync(p); } catch { return undefined; } };
    const usable = (p: string | undefined): p is string => !!p && !NPX_CACHE.test(p) && !NPX_CACHE.test(real(p) ?? '') && SHELL_SAFE.test(p) && fs.existsSync(p);
    if (usable(inputs.own)) {
        // A global install's bin link (/usr/local/bin/rigour) stays put across upgrades; the file it points at may move.
        if (usable(inputs.invoked) && real(inputs.invoked) === real(inputs.own) && /\.(?:c|m)?js$|[\\/]rigour$/.test(inputs.invoked)) return inputs.invoked;
        return inputs.own;
    }
    if (!inputs.repo) return undefined;
    const local = path.join(inputs.repo, 'node_modules', '@rigour-labs', 'cli');
    try {
        const version = JSON.parse(fs.readFileSync(path.join(local, 'package.json'), 'utf8'))?.version;
        const script = path.join(local, 'dist', 'bin.js');
        return version === inputs.version && usable(script) ? script : undefined;
    } catch {
        return undefined;
    }
}

/** This process's own entry script: dist/bin.js beside this module once built; none when run from source (tests). */
function ownScript(): string | undefined {
    const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin.js');
    return fs.existsSync(script) ? script : undefined;
}

/**
 * The installed Rigour a hook only this machine reads should run: `node <installed bin.js>`, with forward slashes (node
 * reads them on every system, and a POSIX shell would read a backslash as an escape), or npx when no install can be
 * found. `found` is where this process runs from and the name it was invoked by.
 */
function installedCli(repo?: string, found: Pick<InstalledCliInputs, 'own' | 'invoked'> = { own: ownScript(), invoked: process.argv[1] }): CliCommand {
    const version = hookCliVersion();
    const script = installedCliScript({ ...found, ...(repo ? { repo } : {}), version });
    return script ? { command: 'node', args: [script.replace(/\\/g, '/')] } : npxCli(version);
}

/**
 * How a hook only this machine reads runs Rigour: the machine's launcher, written (again) here to name the install this
 * process runs from (none when it runs from npx's cache: the launcher then looks on PATH, then runs the pinned npx).
 * The install itself (`installedCli`) when Rigour's home is at a path no shell reads the same.
 */
export function localCli(repo?: string, found: Pick<InstalledCliInputs, 'own' | 'invoked'> = { own: ownScript(), invoked: process.argv[1] }): CliCommand {
    const version = hookCliVersion();
    const own = installedCliScript({ ...found, version });
    const file = machineLauncherPath();
    const loader = machineLoader(file);
    // Never the checkout's own node_modules: a machine hook runs as the developer in every repository, and anyone who
    // can commit to one could put a copy there.
    if (!loader) return installedCli(undefined, found);
    writeLauncher(file, { pin: version, recorded: own ? own.replace(/\\/g, '/') : '' });
    return loader;
}

/** How a hook a team commits runs Rigour: the repository's committed launcher (`.rigour/bin/rigour.mjs`). */
export function repoCli(): CliCommand {
    return repoLoader();
}

/** One argument as every shell an agent runs hooks in reads it: bare when plain, else double-quoted (cmd has no single quotes). */
function shellArg(arg: string): string {
    if (/^[A-Za-z0-9_/@%+=:,.-]+$/.test(arg)) return arg;
    return SHELL_SAFE.test(arg) ? `"${arg}"` : `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** A command as one line a hook config holds. */
export function cliCommandLine(cli: CliCommand): string {
    return [cli.command, ...cli.args].map(shellArg).join(' ');
}

/** Whether a hook command runs Rigour through npx directly (fetched from the registry when not cached), not an installed copy. */
export function runsThroughNpx(command: string): boolean {
    return /^npx\s/.test(command.trim());
}
