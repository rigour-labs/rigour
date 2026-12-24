/**
 * GitHub under RIGOUR_OFFLINE=1: public github.com is never a configured address, so a call is allowed only when the
 * host it will actually reach is a company's own (GitHub Enterprise). Each path is judged by its own host:
 * - `gh` uses GH_HOST. Without it, when every remote reaches one GitHub Enterprise host, Rigour sets GH_HOST to that
 *   host for the gh calls it starts, so they demonstrably reach it (`ghChildEnv`); otherwise `gh api` uses github.com
 *   and any other gh command a remote's host, counted only when every remote reaches the same known host (gh may pick
 *   `upstream` over `origin`; an SSH alias is read as ssh reads it, and one ssh cannot resolve is unknown);
 * - the GitHub API calls Rigour makes itself (learn-reviews, review-post) use GITHUB_API_URL, else api.github.com, and
 *   GitLab's the API its pipeline names;
 * - `git fetch` / `git push` to origin reach origin's host.
 * GITHUB_API_URL never stands in for gh's host, nor GH_HOST for the API's.
 */
import { spawnSync } from 'child_process';
import { sshConnectHost } from './ssh-host.js';
import { isOffline, offlineRefusal } from './offline.js';

type Env = Record<string, string | undefined>;

const PUBLIC_GITHUB = /(^|\.)github\.com$/;
/** Public forges that are not GitHub: never a GitHub Enterprise server, and never an address a team configured. */
const OTHER_FORGES = ['gitlab.com', 'bitbucket.org', 'dev.azure.com', 'ssh.dev.azure.com', 'codeberg.org'];

/**
 * Whether `host` can be a company's own GitHub server: neither public GitHub nor another public forge (a repository
 * on gitlab.com is not one gh can read, and it is public, so offline it is refused like github.com).
 */
export function isCompanyGithubHost(host: string): boolean {
    const name = host.toLowerCase();
    return !PUBLIC_GITHUB.test(name) && !OTHER_FORGES.some(forge => name === forge || name.endsWith(`.${forge}`));
}

/** The host a URL or bare host value names, lower case, or undefined. */
function hostOf(value: string | undefined): string | undefined {
    const raw = value?.trim();
    if (!raw) return undefined;
    try {
        return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
    } catch {
        return undefined;
    }
}

/** An SSH remote's host as written: `ssh://[user@]host[:port]/path` or `[user@]host:path`. */
const SSH_URL = /^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\//i;
const SCP_LIKE = /^(?:[^@/:\s]+@)?([^/:\s]+):(?!\/\/)/;

/**
 * The host `cwd`'s `origin` remote reaches; undefined without one, or when it cannot be known. An SSH remote's host
 * is read as ssh reads it (an alias's HostName, `ssh -G`); when ssh cannot say, the host is unknown, so a caller
 * treats it as public GitHub and refuses: an alias is never taken for an enterprise host on trust.
 */
function originHost(cwd: string): string | undefined {
    return remoteHost(cwd, 'origin');
}

/** The host `remote` in `cwd` reaches, read as `originHost` reads origin's. */
function remoteHost(cwd: string, remote: string): string | undefined {
    const read = spawnSync('git', ['remote', 'get-url', remote], { cwd, encoding: 'utf8', timeout: 5000 });
    const url = read.status === 0 ? read.stdout.trim() : '';
    if (/^https?:\/\//i.test(url)) return hostOf(url);
    const ssh = SSH_URL.exec(url)?.[1] ?? SCP_LIKE.exec(url)?.[1];
    return ssh && ssh.length > 1 ? sshConnectHost(ssh.toLowerCase()) : undefined; // one letter: a Windows drive
}

/** Every remote's host in `cwd`, an unknown one as undefined. */
function remoteHosts(cwd: string): Array<string | undefined> {
    const names = spawnSync('git', ['remote'], { cwd, encoding: 'utf8', timeout: 5000 });
    return (names.status === 0 ? names.stdout.split('\n').map(name => name.trim()).filter(Boolean) : []).map(name => remoteHost(cwd, name));
}

/** The one known host every remote in `cwd` reaches, or undefined (none, an unknown one, or more than one). */
function remotesHost(cwd: string): string | undefined {
    const hosts = remoteHosts(cwd);
    const first = hosts[0];
    return first && hosts.every(host => host === first) ? first : undefined;
}

/**
 * What Rigour adds to the environment of a gh call it starts in `cwd` under offline: GH_HOST set to the one GitHub
 * Enterprise host every remote reaches, when the person set no GH_HOST. Every gh command, `gh api` included, then
 * talks to that host, so a company's server needs no GH_HOST of its own. Nothing otherwise: offline off, GH_HOST
 * already set, remotes that disagree or cannot be resolved, or public GitHub.
 */
export function ghChildEnv(cwd: string, env: Env = process.env): Record<string, string> {
    if (!isOffline(env) || hostOf(env.GH_HOST)) return {};
    const host = remotesHost(cwd);
    return host && isCompanyGithubHost(host) ? { GH_HOST: host } : {};
}

/**
 * The host `gh <subcommand>` will reach from `cwd`, read so that it fails closed: GH_HOST when set, or the one
 * GitHub Enterprise host Rigour passes as GH_HOST under offline (`ghChildEnv`). Otherwise `gh api` uses gh's default
 * host (github.com), and any other gh command picks among the repository's remotes (`upstream` before `origin`), so
 * a remote's host counts only when every remote reaches the same known host; anything else is github.com.
 */
export function ghHost(cwd: string, env: Env = process.env, subcommand?: string): string {
    const explicit = hostOf(env.GH_HOST) ?? ghChildEnv(cwd, env).GH_HOST;
    if (explicit) return explicit;
    if (subcommand === 'api') return 'github.com';
    return remotesHost(cwd) ?? 'github.com';
}

/** The host Rigour's own GitHub API calls reach: GITHUB_API_URL's, else api.github.com. */
export function githubApiHost(apiUrl: string | undefined): string {
    return hostOf(apiUrl) ?? 'api.github.com';
}

/** gh subcommands that only read this machine's own gh settings: no network. */
const GH_LOCAL = new Set(['auth', 'config', '--version', 'version', 'help']);

/** Why `gh <args>` run in `cwd` is refused under offline: it would reach a public forge. Undefined when it may run. */
export function ghOfflineRefusal(args: string[], cwd: string, env: Env = process.env): string | undefined {
    if (GH_LOCAL.has(args[0] ?? '') || !isOffline(env)) return undefined;
    const host = ghHost(cwd, env, args[0]);
    return isCompanyGithubHost(host) ? undefined : offlineRefusal(host, 'set GH_HOST to your GitHub Enterprise host');
}

/** Why a GitHub API call to `apiUrl` (else api.github.com) is refused under offline. Undefined when it may run. */
export function githubApiOfflineRefusal(apiUrl: string | undefined, env: Env = process.env): string | undefined {
    if (!isOffline(env)) return undefined;
    const host = githubApiHost(apiUrl);
    return isCompanyGithubHost(host) ? undefined : offlineRefusal(host, 'set GITHUB_API_URL to your GitHub Enterprise API');
}

/** The same for another forge's API (GitLab's): allowed only on a company's own server, never a public one. */
export function forgeApiOfflineRefusal(apiUrl: string, env: Env = process.env): string | undefined {
    if (!isOffline(env)) return undefined;
    const host = hostOf(apiUrl) ?? apiUrl;
    return isCompanyGithubHost(host) ? undefined : offlineRefusal(host, 'run it where the API is your own server');
}

/** Why a git fetch or push to origin from `cwd` is refused under offline: origin is a public forge. */
export function originOfflineRefusal(cwd: string, env: Env = process.env): string | undefined {
    if (!isOffline(env)) return undefined;
    const host = originHost(cwd) ?? 'github.com';
    return isCompanyGithubHost(host) ? undefined : offlineRefusal(host, "origin is a public forge; run it where origin is your GitHub Enterprise host");
}
