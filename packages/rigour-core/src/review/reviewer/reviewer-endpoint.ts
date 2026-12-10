/**
 * Where each reviewer CLI sends its model calls, read from the same settings the CLI reads: Claude Code's
 * ANTHROPIC_BASE_URL or its cloud-provider switches (names and truthiness as Claude Code 2.1.332 reads them), and
 * Codex's provider as Codex resolves it (codex-endpoint.ts). Rigour cannot police what a CLI contacts itself, so under
 * RIGOUR_OFFLINE=1 a CLI that would call its vendor's public API is refused, with the fix; one pointed at a gateway,
 * the company's cloud account or this machine runs. A URL on a vendor's own domain is the vendor, whatever variable
 * named it. Only a host and path are ever shown, never a user, a password or a query (they can hold a key).
 */
import { codexHomeOf } from './cli-leftovers.js';
import { codexEndpoint } from './codex-endpoint.js';
import { isOffline, offlineRefusal } from '../../utils/offline.js';
import { isLoopbackHost, safeAddress, vendorDomain } from '../../utils/url-display.js';

type Env = Record<string, string | undefined>;

export interface ReviewerEndpoint {
    /** Where the calls go: a host and path, or the cloud provider's name. */
    address: string;
    /** True when that is the vendor's public API, not a gateway the team configured. */
    vendor: boolean;
    /** The setting that chose it. */
    via: string;
}

/** Claude Code's cloud-provider switches, and the variable that overrides each one's endpoint. */
const CLAUDE_CLOUDS: Array<{ use: string; name: string; baseUrl: string }> = [
    { use: 'CLAUDE_CODE_USE_BEDROCK', name: 'Amazon Bedrock', baseUrl: 'ANTHROPIC_BEDROCK_BASE_URL' },
    { use: 'CLAUDE_CODE_USE_VERTEX', name: 'Google Vertex AI', baseUrl: 'ANTHROPIC_VERTEX_BASE_URL' },
    { use: 'CLAUDE_CODE_USE_FOUNDRY', name: 'Microsoft Foundry', baseUrl: 'ANTHROPIC_FOUNDRY_BASE_URL' },
];

/** On as Claude Code reads its switches: 1, true, yes or on, trimmed, in any case. Anything else is off. */
function claudeSwitchOn(value: string | undefined): boolean {
    return ['1', 'true', 'yes', 'on'].includes(value?.trim().toLowerCase() ?? '');
}

/** An endpoint for `url`: the vendor when it is on a vendor's own domain, else the gateway (or this machine) it names. */
function atUrl(url: string, via: string): ReviewerEndpoint {
    return { address: safeAddress(url), vendor: !!vendorDomain(url), via };
}

function claudeEndpoint(env: Env): ReviewerEndpoint {
    const cloud = CLAUDE_CLOUDS.find(c => claudeSwitchOn(env[c.use]));
    if (cloud) {
        const base = env[cloud.baseUrl]?.trim();
        return base ? atUrl(base, `${cloud.use} + ${cloud.baseUrl}`) : { address: cloud.name, vendor: false, via: cloud.use };
    }
    const base = env.ANTHROPIC_BASE_URL?.trim();
    return base ? atUrl(base, 'ANTHROPIC_BASE_URL') : { address: 'api.anthropic.com', vendor: true, via: 'Claude Code default' };
}

function codexOf(env: Env, isolatedEnv?: Env): ReviewerEndpoint {
    const home = codexHomeOf({ CODEX_HOME: isolatedEnv?.CODEX_HOME ?? env.CODEX_HOME });
    const resolved = codexEndpoint(home, env);
    if (resolved.url) return resolved.local || isLoopbackHost(resolved.url) ? { address: safeAddress(resolved.url), vendor: false, via: resolved.via } : atUrl(resolved.url, resolved.via);
    if (resolved.name) return { address: resolved.name, vendor: false, via: resolved.via };
    return { address: 'api.openai.com', vendor: true, via: resolved.via };
}

/** Where `name`'s model calls go with this environment (and, for codex, the judge's own home), or undefined for the API judge. */
export function reviewerEndpoint(name: string, env: Env = process.env, isolatedEnv?: Env): ReviewerEndpoint | undefined {
    if (name === 'claude') return claudeEndpoint(env);
    if (name === 'codex') return codexOf(env, isolatedEnv);
    if (name === 'cursor') return { address: 'Cursor\'s API', vendor: true, via: 'cursor-agent has no gateway setting' };
    return undefined;
}

/** What the fix is for each CLI that points at its vendor. */
const FIX: Record<string, string> = {
    claude: 'set ANTHROPIC_BASE_URL to your gateway, or CLAUDE_CODE_USE_BEDROCK / CLAUDE_CODE_USE_VERTEX / CLAUDE_CODE_USE_FOUNDRY',
    codex: 'choose a custom model provider whose base_url is your gateway (model_provider, or the profile\'s), or OPENAI_BASE_URL for the openai provider',
    cursor: 'leave cursor out of review.reviewer.reviewers',
};

/** Why `name` may not judge under offline, or undefined when it may (or offline is off). */
export function offlineReviewerRefusal(name: string, env: Env = process.env, isolatedEnv?: Env): string | undefined {
    if (!isOffline(env)) return undefined;
    const endpoint = reviewerEndpoint(name, env, isolatedEnv);
    return endpoint?.vendor ? `${name}: ${offlineRefusal(endpoint.address, FIX[name] ?? 'point it at a gateway')}` : undefined;
}
