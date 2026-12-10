/**
 * RIGOUR_OFFLINE=1: Rigour itself contacts only the addresses a team configured (the API judge's url,
 * --api-base-url, the team database, an explicit registry, HF_ENDPOINT, GITHUB_API_URL). The update check and
 * telemetry are off; a default-host download is skipped where a cached or bundled copy will do; anything else that
 * would need an address nobody configured is refused with one line naming the address and the setting that allows it.
 * Rigour cannot police what an agent CLI contacts itself: under offline, a reviewer CLI pointed at its vendor's public
 * API is refused, one pointed at a gateway runs (reviewer-endpoint.ts). docs/GATEWAY.md lists every address.
 */
type Env = Record<string, string | undefined>;

/** Whether the offline switch is on: RIGOUR_OFFLINE set to 1, true, yes or on (any case). */
export function isOffline(env: Env = process.env): boolean {
    return /^(1|true|yes|on)$/i.test(env.RIGOUR_OFFLINE?.trim() ?? '');
}

/** The one line a refused call says: what it would have contacted, and what would allow it (a setting, or another way). */
export function offlineRefusal(address: string, allow: string): string {
    return `RIGOUR_OFFLINE=1: not contacting ${address}; ${allow}`;
}

/** A call the offline switch refused: its message is the one line above. */
export class OfflineRefused extends Error {
    constructor(address: string, allow: string) {
        super(offlineRefusal(address, allow));
        this.name = 'OfflineRefused';
    }
}

/** A host named by a URL or a bare host value, lower case, or undefined. */
function hostOf(value: string | undefined): string | undefined {
    const raw = value?.trim();
    if (!raw) return undefined;
    try {
        return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
    } catch {
        return undefined;
    }
}

const PUBLIC_GITHUB = /(^|\.)github\.com$/;

/**
 * The GitHub host the team configured, when it is its own (GitHub Enterprise): GH_HOST, or GITHUB_API_URL's host,
 * other than github.com. Public GitHub is never a configured address: under offline it is not contacted.
 */
export function configuredGithubHost(env: Env = process.env): string | undefined {
    return [hostOf(env.GH_HOST), hostOf(env.GITHUB_API_URL)].find(host => !!host && !PUBLIC_GITHUB.test(host));
}

/** Why a GitHub call (gh, or the GitHub API) is refused under offline, or undefined when it may run. */
export function githubOfflineRefusal(env: Env = process.env): string | undefined {
    return isOffline(env) && !configuredGithubHost(env) ? offlineRefusal('github.com', 'set GH_HOST or GITHUB_API_URL to your GitHub Enterprise host') : undefined;
}

/** gh subcommands that only read this machine's own gh settings: no network. */
const GH_LOCAL = new Set(['auth', 'config', '--version', 'version', 'help']);

/** Why this `gh` command is refused under offline, or undefined: any gh call that would reach GitHub. */
export function ghOfflineRefusal(args: string[], env: Env = process.env): string | undefined {
    return GH_LOCAL.has(args[0] ?? '') ? undefined : githubOfflineRefusal(env);
}

/** Throws OfflineRefused when offline is on: for a call to `address` that only `allow` would make permissible. */
export function refuseWhenOffline(address: string, allow: string, env: Env = process.env): void {
    if (isOffline(env)) throw new OfflineRefused(address, allow);
}
