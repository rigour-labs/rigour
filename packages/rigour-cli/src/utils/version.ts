/**
 * The update check: one request to the npm registry for the latest version number, at most once a day,
 * cached in Rigour's home. It sends nothing about you or your code, and it never runs in CI, in agent
 * hooks, under DO_NOT_TRACK or RIGOUR_OFFLINE=1, or with RIGOUR_UPDATE_CHECK=0 (docs/GATEWAY.md lists every network call).
 */
import fs from 'fs-extra';
import path from 'path';
import { rigourUserDir, updateCheckOff } from '@rigour-labs/core';

const cacheFile = () => path.join(rigourUserDir(), 'version-cache.json');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const NPM_REGISTRY_URL = 'https://registry.npmjs.org/@rigour-labs/cli/latest';

interface VersionCache {
    latestVersion: string;
    timestamp: number;
}

interface UpdateCheckResult {
    hasUpdate: boolean;
    currentVersion: string;
    latestVersion: string;
}

async function getCachedVersion(): Promise<string | null> {
    try {
        if (await fs.pathExists(cacheFile())) {
            const cache: VersionCache = await fs.readJson(cacheFile());
            if (Date.now() - cache.timestamp < CACHE_TTL_MS) {
                return cache.latestVersion;
            }
        }
    } catch {
        // Ignore cache read errors
    }
    return null;
}

async function cacheVersion(version: string): Promise<void> {
    try {
        await fs.ensureDir(path.dirname(cacheFile()));
        await fs.writeJson(cacheFile(), {
            latestVersion: version,
            timestamp: Date.now()
        } satisfies VersionCache);
    } catch {
        // Ignore cache write errors
    }
}

async function fetchLatestVersion(): Promise<string | null> {
    try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 3000);

        const response = await fetch(NPM_REGISTRY_URL, {
            signal: controller.signal,
            headers: { 'Accept': 'application/json' }
        });

        clearTimeout(timeout);

        if (!response.ok) return null;

        const data = await response.json() as { version?: string };
        return data.version || null;
    } catch {
        // Network errors are non-fatal
        return null;
    }
}

/**
 * Whether `latest` is newer than `current`, by semver's order: a prerelease comes before its release
 * (7.6.0-rc.1 < 7.6.0), and its identifiers compare numerically when both are numbers (rc.2 < rc.10).
 * Build metadata (`+…`) is ignored. A version that does not parse is never called newer.
 */
function isNewerVersion(current: string, latest: string): boolean {
    const a = parseVersion(current);
    const b = parseVersion(latest);
    if (!a || !b) return false;
    for (let i = 0; i < 3; i++) if (a.main[i] !== b.main[i]) return b.main[i] > a.main[i];
    // Same release: a release beats any of its prereleases.
    if (!a.pre.length || !b.pre.length) return a.pre.length > 0 && b.pre.length === 0;
    return comparePrerelease(a.pre, b.pre) < 0;
}

/** Semver's order of two prereleases, identifier by identifier: below 0 when `a` comes first. */
function comparePrerelease(a: string[], b: string[]): number {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (a[i] === undefined || b[i] === undefined) return a[i] === undefined ? -1 : 1; // rc < rc.1
        const order = compareIdentifier(a[i], b[i]);
        if (order) return order;
    }
    return 0;
}

/** Numbers by value, before words; words in ASCII order. */
function compareIdentifier(x: string, y: string): number {
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) - Number(y);
    if (nx !== ny) return nx ? -1 : 1;
    return x === y ? 0 : x < y ? -1 : 1;
}

function parseVersion(version: string): { main: number[]; pre: string[] } | undefined {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version.trim());
    return m ? { main: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] } : undefined;
}

/** Whether this run may ask the registry at all: never in CI, in agent hooks, or when the person opted out. */
function updateCheckAllowed(env: NodeJS.ProcessEnv, argv: string[]): boolean {
    return !updateCheckOff(env) && !argv.includes('hooks');
}

export async function checkForUpdates(currentVersion: string, env: NodeJS.ProcessEnv = process.env, argv: string[] = process.argv): Promise<UpdateCheckResult | null> {
    if (!updateCheckAllowed(env, argv)) return null;
    // Try cache first
    let latestVersion = await getCachedVersion();

    // Fetch from npm if no cache
    if (!latestVersion) {
        latestVersion = await fetchLatestVersion();
        if (latestVersion) {
            await cacheVersion(latestVersion);
        }
    }

    if (!latestVersion) return null;

    return {
        hasUpdate: isNewerVersion(currentVersion, latestVersion),
        currentVersion,
        latestVersion
    };
}
