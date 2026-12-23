/**
 * Rigour's launcher: the small Node script every hook runs Rigour through, so a hook never fails with a stack trace
 * because an install moved (`npm uninstall -g`, another Node version under nvm or fnm, a cleaned store) and a team's
 * committed hooks stop paying for npx on every tool call.
 *
 * Two copies, one script:
 *   - the machine's, in Rigour's home (`~/.rigour/bin/rigour.mjs`), for the hooks only this machine reads (a personal
 *     install's agent hooks, git's pre-push hook in `.git/hooks`). It names the install setup ran from;
 *   - the repository's, committed (`.rigour/bin/rigour.mjs`), for the hooks a team commits (project hook files, a
 *     tracked Husky script). It names no install: each clone runs its own.
 * Either runs, in order: the install it names, Rigour in the repository's node_modules, Rigour on PATH, and last
 * `npx --yes @rigour-labs/cli@<pin>` (a committed copy takes the pinned version only). It answers `--if-enabled`
 * (a repository nobody switched on) before any of that loads, so a hook there costs one `git rev-parse`. When nothing
 * can run, it says so in one line and exits 1: git refuses the push (the gate fails closed), and an agent carries on
 * (a non-blocking hook error), told to run `rigour setup`.
 *
 * A hook runs a copy through `node -e "<loader>"`, a one-line loader every shell (bash, PowerShell, cmd) runs as is:
 * the machine's finds its copy by absolute path and says in one line when it is gone; the repository's looks for its
 * copy from the agent's project directory (Claude Code's CLAUDE_PROJECT_DIR, else where the hook runs) upwards, and does
 * nothing on a checkout without one (a branch from before Rigour).
 */
import fs from 'fs';
import path from 'path';
import { rigourUserDir } from '@rigour-labs/core';
import type { CliCommand } from './hook-cli.js';

/** The launcher's file name, in `bin/` of Rigour's home and of a repository's `.rigour/`. */
const LAUNCHER = 'rigour.mjs';

/** The repository's copy, relative to its root: committed with the hooks that run it. */
export const REPO_LAUNCHER = '.rigour/bin/rigour.mjs';

/** The machine's copy, in Rigour's home. */
export function machineLauncherPath(): string {
    return path.join(rigourUserDir(), 'bin', LAUNCHER);
}

export interface LauncherSettings {
    /** The version a fallback to npx (and a committed copy, always) runs. */
    pin: string;
    /** The machine's copy: the entry script of the install setup ran from ('' when it ran through npx). */
    recorded?: string;
}

/** The launcher's text for these settings. */
export function launcherScript(settings: LauncherSettings): string {
    const machine = settings.recorded !== undefined;
    return `#!/usr/bin/env node
// Rigour's launcher, written by \`rigour setup\`, which writes it again: do not edit. It runs @rigour-labs/cli@${settings.pin}
// for ${machine ? "this machine's hooks" : "the hooks this repository commits"} (see docs/AGENTS.md).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PIN = ${JSON.stringify(settings.pin)};
const RECORDED = ${JSON.stringify(settings.recorded ?? '')};
const MACHINE = ${machine};
const self = fileURLToPath(import.meta.url);
// \`node rigour.mjs <args>\`, or imported by a hook's \`node -e\` loader, where the arguments follow the code directly.
const args = process.argv[1] && path.resolve(process.argv[1]) === self ? process.argv.slice(2) : process.argv.slice(1);
const say = line => process.stderr.write('Rigour: ' + line + '\\n');
const git = (cwd, ...rest) => {
    const run = spawnSync('git', rest, { cwd, encoding: 'utf8' });
    return run.status === 0 ? run.stdout.trim() : '';
};
// A hook that reads the agent's payload on stdin (bin.ts reads it the same way).
const payloadHook = args[0] === 'hooks' && ['run', 'brief', 'brief-file', 'stop', 'push', 'check'].includes(args[1])
    && !args.includes('--help') && !args.includes('-h')
    && !(args[1] === 'push' && args.includes('--git')) && !(args[1] === 'check' && !args.includes('--stdin'));
let stdin;
let dir = process.cwd();
if (args.includes('--if-enabled')) {
    // A machine hook in a repository nobody switched on: silent, before anything else loads.
    dir = process.env.CLAUDE_PROJECT_DIR || '';
    if (!dir && payloadHook && !process.stdin.isTTY) {
        try { stdin = fs.readFileSync(0, 'utf8'); } catch { stdin = ''; }
        try { const said = JSON.parse(stdin || '{}') ?? {}; const cwd = said.cwd || (Array.isArray(said.workspace_roots) && said.workspace_roots[0]); if (typeof cwd === 'string') dir = cwd; } catch { /* not JSON: no cwd in it */ }
    }
    dir ||= process.cwd();
    const common = git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    if (!common || !fs.existsSync(path.join(common, 'rigour-enabled'))) process.exit(0);
}

const versionOf = pkg => { try { return JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')).version; } catch { return undefined; } };
/** An installed Rigour's entry script, when it is there and (for a committed copy) of the pinned version. */
const entry = pkg => {
    const script = path.join(pkg, 'dist', 'bin.js');
    const version = versionOf(pkg);
    return fs.existsSync(script) && version && (MACHINE || version === PIN) ? { script, version } : undefined;
};
function onPath() {
    for (const bin of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
        let link;
        try { link = fs.realpathSync(path.join(bin, 'rigour')); } catch { /* not here */ }
        const pkgs = [
            ...(link && /[\\\\/]dist[\\\\/]bin\\.js$/.test(link) ? [path.dirname(path.dirname(link))] : []),
            path.join(bin, 'node_modules', '@rigour-labs', 'cli'), // npm's global layout on Windows
            path.join(bin, '..', 'lib', 'node_modules', '@rigour-labs', 'cli'), // and elsewhere
        ];
        for (const pkg of pkgs) { const found = entry(pkg); if (found) return found; }
    }
    return undefined;
}
const root = MACHINE ? git(dir, 'rev-parse', '--show-toplevel') : path.resolve(path.dirname(self), '..', '..');
const candidates = [
    ...(RECORDED && fs.existsSync(RECORDED) ? [{ script: RECORDED, from: 'recorded' }] : []),
    // A machine hook never runs a copy from the checkout: anyone who can commit to the repository could put one there,
    // and the hook runs as the developer in every repository. Only the committed launcher (a team's own) uses it.
    ...(!MACHINE && root ? [entry(path.join(root, 'node_modules', '@rigour-labs', 'cli'))].filter(Boolean).map(found => ({ ...found, from: 'repository' })) : []),
    ...[onPath()].filter(Boolean).map(found => ({ ...found, from: 'PATH' })),
];
// What a hook says when the install it was set up with is gone, and what it does instead.
const gone = RECORDED && !fs.existsSync(RECORDED) ? RECORDED + ' is gone (uninstalled, or another Node version is active)' : '';
const repair = 'Run \`rigour setup\` to repair the hooks.';

let ran = false;
for (const found of candidates) {
    if (gone && found.from !== 'recorded') say(gone + '; ran Rigour ' + found.version + ' from ' + found.script + ' instead. ' + repair);
    process.argv = [process.argv[0], found.script, ...args];
    if (stdin !== undefined) globalThis.__RIGOUR_HOOK_STDIN__ = stdin;
    try {
        await import(pathToFileURL(found.script).href);
        ran = true;
        break;
    } catch (error) {
        // An install that cannot load (a dependency gone with a cleaned store): the next one, else npx.
        if (!/MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|ERR_UNSUPPORTED_DIR_IMPORT/.test(String(error?.code ?? error))) throw error;
        say(found.script + ' could not load (' + String(error?.message ?? error).split('\\n')[0] + ').');
    }
}
if (!ran) {
    if (gone) say(gone + '; running npx --yes @rigour-labs/cli@' + PIN + ' instead (a download when not cached). ' + repair);
    const marker = path.join(os.tmpdir(), 'rigour-started-' + process.pid + '-' + Date.now());
    const npx = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['--yes', '@rigour-labs/cli@' + PIN, ...args], {
        stdio: [stdin === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
        ...(stdin === undefined ? {} : { input: stdin }),
        env: { ...process.env, RIGOUR_STARTED_FILE: marker },
        shell: process.platform === 'win32',
    });
    const started = fs.existsSync(marker);
    fs.rmSync(marker, { force: true });
    if (!started && npx.status !== 0) {
        // Exit 1: git refuses the push (the gate fails closed); an agent carries on (a hook error that does not block).
        say('could not start: no installed Rigour was found, and npx could not fetch @rigour-labs/cli@' + PIN + ' (offline, or the registry cannot be reached). '
            + (args.includes('--git') ? 'This push was not checked. Install Rigour (npm install -g @rigour-labs/cli) and run \`rigour setup\` here, or push again online.' : 'Install Rigour (npm install -g @rigour-labs/cli), then ' + repair.toLowerCase()));
        process.exit(1);
    }
    process.exit(npx.status ?? 1);
}
`;
}

/** The pin and recorded install a launcher's text names; undefined for text that is no launcher. */
export function readLauncher(text: string): LauncherSettings | undefined {
    const pin = /^const PIN = ("[^"\n]*");$/m.exec(text)?.[1];
    const recorded = /^const RECORDED = ("[^"\n]*");$/m.exec(text)?.[1];
    const machine = /^const MACHINE = (true|false);$/m.exec(text)?.[1];
    if (!pin || recorded === undefined || !machine) return undefined;
    return { pin: JSON.parse(pin), ...(machine === 'true' ? { recorded: JSON.parse(recorded) } : {}) };
}

/** Writes a launcher, unless the file already holds exactly that; returns the text written. */
export function writeLauncher(file: string, settings: LauncherSettings): string {
    const text = launcherScript(settings);
    let current: string | undefined;
    try { current = fs.readFileSync(file, 'utf8'); } catch { /* none yet */ }
    if (current !== text) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text, { mode: 0o755 });
    }
    return text;
}

/** A path as a JS string literal inside a double-quoted shell argument: forward slashes, no quote of either kind. */
function jsPath(file: string): string {
    return `'${file.replace(/\\/g, '/').replace(/'/g, '\\x27')}'`;
}

/** Characters no shell reads the same inside double quotes. */
const UNSAFE = /["$`%!\n\r]/;

/**
 * How a hook only this machine reads runs the machine's launcher at `file`: a `node -e` loader that runs it, or says in
 * one line that it is gone (exit 1). Undefined for a path no shell reads the same.
 */
export function machineLoader(file: string): CliCommand | undefined {
    if (UNSAFE.test(file)) return undefined;
    const s = jsPath(file);
    const code = `const s=${s};require('fs').existsSync(s)?import(require('url').pathToFileURL(s)):(console.error('Rigour: '+s+' is gone, so this hook did not run. Run rigour setup to repair it, or rigour uninstall to remove it (--machine: from every repository).'),process.exitCode=1)`;
    return { command: 'node', args: ['-e', code] };
}

/**
 * How a hook a team commits runs the repository's launcher: a `node -e` loader that finds `.rigour/bin/rigour.mjs` from
 * the agent's project directory upwards and runs it, and does nothing on a checkout without one.
 */
export function repoLoader(): CliCommand {
    const code = "const p=require('path'),f=require('fs');let d=process.env.CLAUDE_PROJECT_DIR||process.cwd(),s;for(;;){s=p.join(d,'.rigour','bin','rigour.mjs');if(f.existsSync(s)||p.dirname(d)==d)break;d=p.dirname(d)}f.existsSync(s)&&import(require('url').pathToFileURL(s))";
    return { command: 'node', args: ['-e', code] };
}

/** What a hook command runs Rigour with: a launcher (the machine's, by its path, or the repository's), or neither. */
export function launcherOf(command: string): { kind: 'machine'; file: string } | { kind: 'repository' } | undefined {
    if (!/^node -e "/.test(command.trim())) return undefined;
    if (command.includes(".rigour','bin','rigour.mjs'")) return { kind: 'repository' };
    const file = /const s='([^']+)'/.exec(command)?.[1];
    return file ? { kind: 'machine', file: file.replace(/\\x27/g, "'") } : undefined;
}

/** A hook command as a person reads it: a launcher by what it is, anything else as written. */
export function commandLabel(command: string): string {
    const launcher = launcherOf(command);
    if (!launcher) return command;
    return launcher.kind === 'machine' ? `Rigour's launcher (${launcher.file})` : `the repository's launcher (${REPO_LAUNCHER})`;
}
