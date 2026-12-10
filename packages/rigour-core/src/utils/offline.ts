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

/** Throws OfflineRefused when offline is on: for a call to `address` that only `allow` would make permissible. */
export function refuseWhenOffline(address: string, allow: string, env: Env = process.env): void {
    if (isOffline(env)) throw new OfflineRefused(address, allow);
}
