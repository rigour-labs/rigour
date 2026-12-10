/**
 * GitHub under RIGOUR_OFFLINE=1: public github.com is never a configured address, so a call is allowed only when the
 * host it will actually reach is a company's own (GitHub Enterprise). Each path is judged by its own host:
 * - `gh` uses GH_HOST, else the host of the repository's `origin` (an SSH alias read as the host it names);
 * - the GitHub API calls Rigour makes itself (learn-reviews, review-post) use GITHUB_API_URL, else api.github.com;
 * - `git fetch` / `git push` to origin reach origin's host.
 * GITHUB_API_URL never stands in for gh's host, nor GH_HOST for the API's.
 */
import { spawnSync } from 'child_process';
import { canonicalRemote } from '../storage/repository-origin.js';
import { isOffline, offlineRefusal } from './offline.js';

type Env = Record<string, string | undefined>;

const PUBLIC_GITHUB = /(^|\.)github\.com$/;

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

/** The host of `cwd`'s `origin` remote, an SSH alias read as the host it names; undefined without one. */
export function originHost(cwd: string): string | undefined {
    const remote = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8', timeout: 5000 });
    const url = remote.status === 0 ? canonicalRemote(remote.stdout.trim()) : undefined;
    return url ? hostOf(url) : undefined;
}

/** The host `gh` will reach from `cwd`: GH_HOST, else origin's host, else github.com (gh's default). */
export function ghHost(cwd: string, env: Env = process.env): string {
    return hostOf(env.GH_HOST) ?? originHost(cwd) ?? 'github.com';
}

/** The host Rigour's own GitHub API calls reach: GITHUB_API_URL's, else api.github.com. */
export function githubApiHost(apiUrl: string | undefined): string {
    return hostOf(apiUrl) ?? 'api.github.com';
}

/** gh subcommands that only read this machine's own gh settings: no network. */
const GH_LOCAL = new Set(['auth', 'config', '--version', 'version', 'help']);

/** Why `gh <args>` run in `cwd` is refused under offline: it would reach public GitHub. Undefined when it may run. */
export function ghOfflineRefusal(args: string[], cwd: string, env: Env = process.env): string | undefined {
    if (GH_LOCAL.has(args[0] ?? '') || !isOffline(env)) return undefined;
    const host = ghHost(cwd, env);
    return PUBLIC_GITHUB.test(host) ? offlineRefusal(host, "set GH_HOST to your GitHub Enterprise host (gh uses it, else origin's host)") : undefined;
}

/** Why a GitHub API call to `apiUrl` (else api.github.com) is refused under offline. Undefined when it may run. */
export function githubApiOfflineRefusal(apiUrl: string | undefined, env: Env = process.env): string | undefined {
    if (!isOffline(env)) return undefined;
    const host = githubApiHost(apiUrl);
    return PUBLIC_GITHUB.test(host) ? offlineRefusal(host, 'set GITHUB_API_URL to your GitHub Enterprise API') : undefined;
}

/** Why a git fetch or push to origin from `cwd` is refused under offline: origin is public GitHub. */
export function originOfflineRefusal(cwd: string, env: Env = process.env): string | undefined {
    if (!isOffline(env)) return undefined;
    const host = originHost(cwd) ?? 'github.com';
    return PUBLIC_GITHUB.test(host) ? offlineRefusal(host, "origin is public GitHub; run it where origin is your GitHub Enterprise host") : undefined;
}
