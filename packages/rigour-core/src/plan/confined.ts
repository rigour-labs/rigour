/**
 * How a plan's proof tests are run: an agent names them and Rigour starts them by itself, so they get less than the
 * agent's own shell would. No variable that holds a secret is passed on, nor one of git's own. Where the system can
 * confine a program (`sandbox-exec` on macOS, bubblewrap on Linux when it is installed), they also write only to the
 * copy they run in and a temporary folder, reach no network but this machine's own, and cannot read the usual places of
 * logins and keys. Where it cannot, Rigour starts none by itself: a person does, with `rigour plan check`.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { secretVariables } from '../review/reviewer/judge-env.js';
import { withoutGit } from '../utils/without-git.js';

export interface Command { bin: string; args: string[]; env?: Record<string, string> }

/** Where logins and keys are kept, under the home directory. */
const LOGINS = ['.ssh', '.aws', '.azure', '.gnupg', '.kube', '.docker', '.config/gh', '.config/gcloud', '.netrc', '.npmrc', '.pypirc', '.git-credentials', '.rigour', '.claude', '.codex', '.cursor', 'Library/Keychains'];
/** What test runners write beside the installed packages, wherever the tests run. */
const CACHES = ['.vite', '.vite-temp', '.vitest', '.cache'];

/** What a program says when it was kept from something, which is no failure of the test. */
export const KEPT_FROM = /\b(?:EROFS|EACCES|EPERM|ENETUNREACH|ENETDOWN|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN|ECONNREFUSED)\b|Read-only file system|Operation not permitted|Permission denied|Network is unreachable|getaddrinfo|name resolution/i;

/** The environment, less every variable that holds a secret or a way to one, and git's own. */
export function withoutSecrets(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const secret = new Set(secretVariables('', env));
    return withoutGit(Object.fromEntries(Object.entries(env).filter(([name]) => !secret.has(name))));
}

const real = (file: string): string => { try { return fs.realpathSync.native(file); } catch { return path.resolve(file); } };
const loginPlaces = (home: string): string[] => LOGINS.map(name => path.join(home, name)).filter(place => fs.existsSync(place)).map(real);
const holds = (folder: string, file: string): boolean => file === folder || file.startsWith(`${folder}${path.sep}`);

/** What to hide of a login place: all of it, or, where the work itself is inside (an agent keeps its worktrees in its own folder), everything beside the way to it. */
function hidden(place: string, work: string[]): string[] {
    if (!work.some(folder => holds(place, folder))) return [place];
    if (work.includes(place)) return [];
    return fs.readdirSync(place).map(name => real(path.join(place, name))).filter(at => fs.existsSync(at)).flatMap(at => hidden(at, work));
}

/** The runners' cache folders beside each installed `node_modules` on the way up from `dir` to `root`; made, since a folder that is not there cannot be opened up. */
function cachesFrom(dir: string, root: string): string[] {
    const found: string[] = [];
    for (let at = path.resolve(dir); at.startsWith(path.resolve(root)); at = path.dirname(at)) {
        const modules = path.join(at, 'node_modules');
        if (fs.existsSync(modules)) found.push(...CACHES.map(name => path.join(real(modules), name)));
        if (at === path.resolve(root)) break;
    }
    return found.filter(folder => { try { fs.mkdirSync(folder, { recursive: true }); return true; } catch { return false; } });
}

const quoted = (file: string): string => JSON.stringify(file);

/** macOS: everything but writes outside, the network beyond this machine, and the logins. */
function macProfile(writable: string[], logins: string[]): string {
    const each = (places: string[]) => places.map(place => `(subpath ${quoted(place)})`).join(' ');
    return [
        '(version 1)', '(allow default)',
        '(deny file-write*)', `(allow file-write* (subpath "/dev") ${each(writable)})`,
        // Listening is allowed at any address, which a server that names none asks for; calling out, to this machine alone. "local ip" says nothing of where a call goes.
        '(deny network*)', '(allow network-bind (local ip "*:*"))', '(allow network-inbound (local ip "*:*"))', '(allow network-outbound (remote ip "localhost:*"))',
        `(allow network* ${each(writable)})`, // sockets that are files
        ...(logins.length ? [`(deny file-read* ${each(logins)})`] : []),
    ].join('\n');
}

/** Linux: the whole disk read-only but for these folders, a network of its own with only loopback, and empty places where logins are. */
function bubblewrapArgs(writable: string[], logins: string[]): string[] {
    return [
        '--die-with-parent', '--new-session', '--unshare-net', '--unshare-pid', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
        ...writable.flatMap(folder => ['--bind', folder, folder]),
        ...logins.flatMap(place => (fs.statSync(place).isDirectory() ? ['--tmpfs', place] : ['--ro-bind', os.devNull, place])),
    ];
}

let bubblewrapWorks: boolean | undefined;
/** Whether bubblewrap is here and the kernel lets it start; asked once. */
function hasBubblewrap(): boolean {
    return bubblewrapWorks ??= spawnSync('bwrap', [...bubblewrapArgs([], []), 'true'], { stdio: 'ignore', timeout: 20_000 }).status === 0;
}

type System = 'darwin' | 'linux';

/** Said where nothing can confine a test: who can run it instead. */
export const UNCONFINED = { again: true as const, notRun: `nothing on this machine can keep a test an agent names away from your files and the network${process.platform === 'linux' ? ' (bubblewrap can, once installed)' : ''}. A person can run it in their own terminal: rigour plan check` };

/** What the confining program itself says when it could not start the test, as inside another sandbox, which macOS does not allow. */
export const NOT_CONFINED = /^(?:sandbox-exec|bwrap): /;

/** What this machine can confine a program with; undefined when nothing here can. */
export function systemHere(): System | undefined {
    if (process.platform === 'darwin') return fs.existsSync('/usr/bin/sandbox-exec') ? 'darwin' : undefined;
    return process.platform === 'linux' && hasBubblewrap() ? 'linux' : undefined;
}

/**
 * The command as it is to be started; undefined where the system has nothing to confine it with. `cwd` is in `root`,
 * which it may write to with `tmp`, unless that is `top`: the person's checkout is only read.
 */
export function confined(command: Command, at: { root: string; top: string; cwd: string; tmp: string }, system = systemHere()): Command | undefined {
    if (!system) return undefined;
    const writable = [...new Set([...(real(at.root) === real(at.top) ? [] : [real(at.root)]), real(at.tmp), ...cachesFrom(at.cwd, at.root)])];
    const logins = loginPlaces(os.homedir()).flatMap(place => hidden(place, [...writable, real(at.root), real(at.top)]));
    return system === 'darwin'
        ? { ...command, bin: '/usr/bin/sandbox-exec', args: ['-p', macProfile(writable, logins), command.bin, ...command.args] }
        : { ...command, bin: 'bwrap', args: [...bubblewrapArgs(writable, logins), command.bin, ...command.args] };
}
