/**
 * Where each reviewer CLI sends its model calls, read from the same settings the CLI reads: Claude Code's
 * ANTHROPIC_BASE_URL or its cloud-provider switches (names as Claude Code 2.1.332 reads them), Codex's chosen
 * provider's `base_url`. Rigour cannot police what a CLI contacts itself, so under RIGOUR_OFFLINE=1 a CLI pointed at its
 * vendor's public API is refused, with the fix; one pointed at a gateway or the company's cloud account runs.
 * Only a host is ever shown, never a user, a password or a query (they can hold a key).
 */
import { codexHomeOf } from './cli-leftovers.js';
import { codexBaseUrl } from './codex-model.js';
import { isOffline, offlineRefusal } from '../../utils/offline.js';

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

/** A URL as a host and path: no user, password, query or fragment. A value that is not a URL is named as unreadable. */
export function safeAddress(raw: string): string {
    try {
        const url = new URL(raw);
        return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
    } catch {
        return '(not a URL)';
    }
}

const on = (value: string | undefined) => !!value && value !== '0' && value.toLowerCase() !== 'false';

function claudeEndpoint(env: Env): ReviewerEndpoint {
    const cloud = CLAUDE_CLOUDS.find(c => on(env[c.use]));
    if (cloud) {
        const base = env[cloud.baseUrl]?.trim();
        return { address: base ? safeAddress(base) : cloud.name, vendor: false, via: base ? `${cloud.use} + ${cloud.baseUrl}` : cloud.use };
    }
    const base = env.ANTHROPIC_BASE_URL?.trim();
    return base ? { address: safeAddress(base), vendor: false, via: 'ANTHROPIC_BASE_URL' } : { address: 'api.anthropic.com', vendor: true, via: 'Claude Code default' };
}

function codexEndpoint(env: Env, isolatedEnv?: Env): ReviewerEndpoint {
    const home = codexHomeOf({ CODEX_HOME: isolatedEnv?.CODEX_HOME ?? env.CODEX_HOME });
    const base = codexBaseUrl(home);
    return base ? { address: safeAddress(base), vendor: false, via: `model_providers base_url in ${home}/config.toml` } : { address: 'api.openai.com', vendor: true, via: 'Codex default' };
}

/** Where `name`'s model calls go with this environment (and, for codex, the judge's own home), or undefined for the API judge. */
export function reviewerEndpoint(name: string, env: Env = process.env, isolatedEnv?: Env): ReviewerEndpoint | undefined {
    if (name === 'claude') return claudeEndpoint(env);
    if (name === 'codex') return codexEndpoint(env, isolatedEnv);
    if (name === 'cursor') return { address: 'Cursor\'s API', vendor: true, via: 'cursor-agent has no gateway setting' };
    return undefined;
}

/** What the fix is for each CLI that points at its vendor. */
const FIX: Record<string, string> = {
    claude: 'set ANTHROPIC_BASE_URL to your gateway, or CLAUDE_CODE_USE_BEDROCK / CLAUDE_CODE_USE_VERTEX / CLAUDE_CODE_USE_FOUNDRY',
    codex: 'give codex a custom model provider with base_url in its config.toml',
    cursor: 'leave cursor out of review.reviewer.reviewers',
};

/** Why `name` may not judge under offline, or undefined when it may (or offline is off). */
export function offlineReviewerRefusal(name: string, env: Env = process.env, isolatedEnv?: Env): string | undefined {
    if (!isOffline(env)) return undefined;
    const endpoint = reviewerEndpoint(name, env, isolatedEnv);
    return endpoint?.vendor ? `${name}: ${offlineRefusal(endpoint.address, FIX[name] ?? 'point it at a gateway')}` : undefined;
}
