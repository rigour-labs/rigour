/**
 * Every address Rigour would contact with this environment and configuration, for `rigour doctor`: Rigour's own
 * calls (on, off, or refused by RIGOUR_OFFLINE=1), each reviewer CLI's endpoint, and the team database's host. Never a
 * secret: a URL is shown as its host and path (reviewer-endpoint.ts), the team database as its host and port.
 * docs/GATEWAY.md describes each line.
 */
import { hfEndpoint, hfOfflineAllow } from './hf-endpoint.js';
import { isOffline } from './offline.js';
import { ghChildEnv, ghHost, githubApiHost, isCompanyGithubHost } from './github-offline.js';
import { envProxyState, type EnvProxy } from './env-proxy.js';
import { isTelemetryEnabled, updateCheckOff } from '../telemetry/telemetry.js';
import { reviewerEndpoint } from '../review/reviewer/reviewer-endpoint.js';
import { safeAddress } from './url-display.js';

type Env = Record<string, string | undefined>;

export type EgressState = 'on' | 'off' | 'refused';

export interface EgressLine {
    group: 'rigour' | 'reviewer' | 'team' | 'tools';
    what: string;
    address: string;
    state: EgressState;
    /** Why it is off or refused, or when it happens. */
    note: string;
    /** Where the address comes from: Rigour's default, a variable, Rigour's settings, or this checkout's rigour.yml. */
    source: string;
}

const DEFAULT = "Rigour's default";
/** Said of an address from rigour.yml: whose it is, and what offline does with it (review/config-at-base.ts). */
const CHECKOUT = "this checkout's rigour.yml; offline, it is used only when the base's rigour.yml has the same value (a review's base, or in CI the pull request's target or default branch), and as it is only by a local run with no base";

export interface EgressInput {
    env?: Env;
    /** The repository: gh reaches its origin's host when GH_HOST is unset. */
    cwd?: string;
    /** review.reviewer.reviewers, and whether the reviewer is on in rigour.yml. */
    reviewers: string[];
    reviewerEnabled: boolean;
    /** review.reviewer.api.url, when the team configured the API judge. */
    apiJudgeUrl?: string;
    /** gates.deprecated_dependencies: whether it is on, and its registry. */
    registryCheck: { enabled: boolean; registry?: string };
    /** deep.apiBaseUrl from Rigour's settings: the --api-base-url default. */
    deepBaseUrl?: string;
    /** The team database URL, when team mode is configured: only its host is used. */
    teamDatabaseUrl?: string;
    /** A judge's own environment (a profile's CODEX_HOME). */
    codexEnv?: Env;
    /** Whether telemetry would send (it reads the person's stored answer); asked of telemetry.ts when not given. */
    telemetry?: boolean;
}

export interface EgressPlan { offline: boolean; proxy: EnvProxy; lines: EgressLine[]; refusedOffline: EgressLine[] }

/** A team database URL as host and port: never the user, the password or the database name. */
function databaseHost(raw: string): string {
    try {
        const url = new URL(raw);
        return url.port ? `${url.hostname}:${url.port}` : url.hostname;
    } catch {
        return '(not a URL)';
    }
}

/** On; refused under offline when nobody configured the address (`allow` says what would); off with a reason. */
function state(offline: boolean, configured: boolean, off?: string): { state: EgressState; note?: string } {
    if (off) return { state: 'off', note: off };
    if (offline && !configured) return { state: 'refused' };
    return { state: 'on' };
}

function line(group: EgressLine['group'], what: string, address: string, decided: { state: EgressState; note?: string }, when: string, allow: string, source: string = DEFAULT): EgressLine {
    const note = decided.state === 'refused' ? `refused under RIGOUR_OFFLINE=1; ${allow}` : decided.note ?? when;
    return { group, what, address, state: decided.state, note, source };
}

function rigourLines(input: EgressInput, env: Env, offline: boolean): EgressLine[] {
    const hf = hfEndpoint(env);
    const github = env.GITHUB_API_URL?.trim();
    const apiHost = githubApiHost(github);
    // As `gh api` reaches it (the reviewer, outcomes and backtest init read with it): GH_HOST; offline, the GitHub
    // Enterprise host every remote reaches, which Rigour passes to gh as GH_HOST; else github.com.
    const cwd = input.cwd ?? process.cwd();
    const gh = ghHost(cwd, env, 'api');
    const ghSource = env.GH_HOST?.trim() ? 'GH_HOST'
        : ghChildEnv(cwd, env).GH_HOST ? "every remote of this repository (Rigour sets GH_HOST to it for its gh calls)" : "gh's default for gh api (GH_HOST unset)";
    const telemetry = input.telemetry ?? isTelemetryEnabled({ env });
    const registry = input.registryCheck.registry;
    return [
        line('rigour', 'Update check', 'registry.npmjs.org', state(offline, false, updateCheckOff(env)), 'once a day, a CLI command', ''),
        line('rigour', 'Telemetry', 'api.mixpanel.com', state(offline, false, telemetry ? undefined : (offline ? 'RIGOUR_OFFLINE=1' : 'not opted in')), 'opted in', ''),
        line('rigour', 'Hugging Face (local models, version check, embedding model)', safeAddress(hf.base), state(offline, hf.configured), hf.invalid ?? 'first local model or embedding run; cached after', `${hfOfflineAllow(env)}; cached models are still used`, hf.configured ? 'HF_ENDPOINT' : DEFAULT),
        line('rigour', 'llama.cpp engine download', 'github.com', state(offline, false), 'first local model run without llama-cli', 'install llama-cli on PATH'),
        line('rigour', 'Deprecated-dependencies registry', safeAddress(registry ?? 'https://registry.npmjs.org'), state(offline, !!registry, input.registryCheck.enabled ? undefined : 'gates.deprecated_dependencies.enabled is false'), 'rigour check, cached a day', 'set gates.deprecated_dependencies.registry', registry ? CHECKOUT : DEFAULT),
        line('rigour', '--deep cloud provider', input.deepBaseUrl ? safeAddress(input.deepBaseUrl) : "the provider's public API", state(offline, !!input.deepBaseUrl), 'only with --deep and a key', 'pass --api-base-url (or set deep.apiBaseUrl)', input.deepBaseUrl ? "deep.apiBaseUrl in Rigour's settings (--api-base-url wins)" : DEFAULT),
        ...(input.apiJudgeUrl ? [line('rigour', 'API judge (review.reviewer.api.url)', safeAddress(input.apiJudgeUrl), state(offline, true), 'each review that names api', '', CHECKOUT)] : []),
        line('rigour', 'GitHub API (learn-reviews, review-post)', github ? safeAddress(github) : 'api.github.com', state(offline, isCompanyGithubHost(apiHost)), 'only those commands', 'set GITHUB_API_URL to your GitHub Enterprise API', github ? 'GITHUB_API_URL' : DEFAULT),
        line('rigour', 'gh (pull request, reviews, CI results, goal check, brief goal, backtest init, setup --github)', gh, state(offline, isCompanyGithubHost(gh)),
            'the reviewer, outcomes, the goal check, rigour brief, backtest init', 'set GH_HOST to your GitHub Enterprise host; the review and brief go on without pull request context, and say so', ghSource),
    ];
}

/** Programs Rigour starts that reach the network by their own settings: listed with what offline does to them. */
function toolLines(offline: boolean): EgressLine[] {
    const own = (note: string): { state: EgressState; note: string } => ({ state: 'on', note: offline ? `${note}; not refused under RIGOUR_OFFLINE=1: it uses npm's or git's own settings` : note });
    return [
        line('tools', '`rigour setup` semantic library install (npm install)', "npm's configured registry", own('once, after a yes; --no-semantic skips it'), '', '', "npm's settings"),
        line('tools', 'Agent hooks and the MCP server (npx @rigour-labs/cli, @rigour-labs/mcp)', "npm's configured registry", own('the MCP server resolves its pinned version on each start; a hook only when no installed Rigour of its version is found (in the clone, on PATH); a warm npm cache or an internal registry serves it'), '', '', "npm's settings"),
        line('tools', '`rigour demo --repo <url>` (git clone)', 'the URL you give', own('only that command'), '', '', 'the command line'),
    ];
}

function reviewerLines(input: EgressInput, env: Env, offline: boolean): EgressLine[] {
    return input.reviewers.flatMap(name => {
        const endpoint = reviewerEndpoint(name, env, name === 'codex' ? input.codexEnv : undefined);
        if (!endpoint) return [];
        const off = input.reviewerEnabled ? undefined : 'review.reviewer.enabled is false';
        const decided = state(offline, !endpoint.vendor, off);
        return [line('reviewer', name, endpoint.address, decided, endpoint.vendor ? "the vendor's public API" : 'a gateway or cloud account you configured', 'point it at a gateway (docs/GATEWAY.md)', `${name}'s own settings: ${endpoint.via}`)];
    });
}

function linesFor(input: EgressInput, env: Env, offline: boolean): EgressLine[] {
    const team = input.teamDatabaseUrl
        ? line('team', 'Team PostgreSQL', databaseHost(input.teamDatabaseUrl), { state: 'on' }, 'the start of an agent session, sync, team commands, Studio', '', 'the team configuration (RIGOUR_TEAM_DATABASE_URL, its command, or team.json)')
        : line('team', 'Team PostgreSQL', '(not configured)', { state: 'off', note: 'team mode is not configured' }, '', '', 'none');
    return [...rigourLines(input, env, offline), ...reviewerLines(input, env, offline), team, ...toolLines(offline)];
}

/**
 * The plan: offline on or off, whether proxy variables are honoured, every address with its state, and what
 * RIGOUR_OFFLINE=1 refuses (or would refuse, when it is off) with this configuration.
 */
export function egressPlan(input: EgressInput): EgressPlan {
    const env = input.env ?? process.env;
    const offline = isOffline(env);
    const lines = linesFor(input, env, offline);
    const underOffline = offline ? lines : linesFor(input, { ...env, RIGOUR_OFFLINE: '1' }, true);
    return { offline, proxy: envProxyState(env), lines, refusedOffline: underOffline.filter(l => l.state === 'refused') };
}
