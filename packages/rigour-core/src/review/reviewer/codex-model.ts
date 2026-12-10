/**
 * The person's own model for a codex judge that runs code. It runs with `--ignore-user-config` (judge-sandbox.ts), so
 * from its home's config.toml Rigour passes back, as `-c` overrides, only `model`, `model_provider`, and of the chosen
 * provider's table only `name`, `base_url`, `env_key`, `wire_api`, `requires_openai_auth`, `env_http_headers` (variable
 * names) and `query_params` holding only `api-version`, plus the top-level `cli_auth_credentials_store` and
 * `forced_login_method`. A provider whose table may carry a credential is refused, read-only and for run_code alike:
 * any literal `http_headers`, any other query parameter, a bearer token or a key's shape, or a base_url with a user, a
 * password or a key in its query. Rigour won't put them on a command line, where any process can read them. The
 * provider's key variable is the judge's own login, kept in its environment; the record names the model.
 */
import fs from 'fs';
import path from 'path';
import { modelSettings } from './judge-isolation.js';
import { loginVariableRefusal } from './judge-env.js';
import { ADAPTERS, type ReviewerName } from './adapters.js';
import { codexHomeOf } from './cli-leftovers.js';

/**
 * Why a judge may not review here at all (adapters.ts `reviewRefusal`, or a codex provider that cannot run without its
 * config.toml), or undefined. `untrusted`: an independent or CI review. `env`: the judge's own variables (a Codex home).
 */
export function judgeRefusal(name: ReviewerName, version: string | undefined, untrusted: boolean, env: Record<string, string> | undefined): string | undefined {
    const refused = ADAPTERS[name].reviewRefusal?.(version, untrusted);
    if (refused || name !== 'codex') return refused;
    const codex = codexReadOnly(codexHomeOf(env));
    return 'refused' in codex ? codex.refused : undefined;
}

/** A read-only codex judge's model settings as `-c` overrides, since it runs without its config.toml; nothing for another judge. */
export function readOnlyConfig(name: ReviewerName, env: Record<string, string> | undefined): { codexConfig?: string[] } {
    if (name !== 'codex') return {};
    const codex = codexReadOnly(codexHomeOf(env));
    return 'overrides' in codex ? { codexConfig: codex.overrides } : {};
}

export interface CodexModel { overrides: string[]; model?: string; keyVariable?: string; refused?: string; credentials?: boolean }

/**
 * The provider settings passed back: how to reach it and how it signs in by name. `query_params` holding only known
 * settings (Azure's `api-version`), `requires_openai_auth` and `env_http_headers` (which names variables, never holds
 * values) are ordinary settings. Literal `http_headers` are never passed back: a header's value is a credential too
 * often to tell by its shape (credentialIn).
 */
const PROVIDER_KEYS = new Set(['name', 'base_url', 'env_key', 'wire_api', 'requires_openai_auth', 'env_http_headers', 'query_params']);
/** Query parameters that are settings, never credentials. */
const SAFE_QUERY_PARAMS = new Set(['api-version']);
/** A value that is a credential whatever its name: a bearer string or a provider key's shape. */
const SECRET_VALUE = /^\s*bearer\s|^sk-[\w-]{8,}|^[A-Za-z0-9_-]{32,}$/i;
/** Top-level settings that decide how codex signs in, passed back too since the judge runs without its config.toml. */
const LOGIN_KEYS = ['cli_auth_credentials_store', 'forced_login_method'];

/** The `name = value` pairs of an inline TOML table (`{ "api-version" = "2025-04-01" }`). */
function inlinePairs(value: string): Array<[string, string]> {
    // A quoted name may hold anything (`"x-example-auth: …"`); a bare one is a TOML bare key.
    return [...value.matchAll(/(?:"([^"]*)"|'([^']*)'|([\w.-]+))\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,}\s]+))/g)].map(m => [m[1] ?? m[2] ?? m[3], m[4] ?? m[5] ?? m[6]]);
}

/**
 * Whether a provider setting may hold a literal credential: any literal `http_headers` (inline or as a table), a query
 * parameter other than a known setting, or a bearer token or a key's shape anywhere. `env_key` and `env_http_headers`
 * name variables, never hold values.
 */
function credentialIn(key: string, value: string): boolean {
    if (key === 'env_key' || key === 'env_http_headers' || key.startsWith('env_http_headers.')) return false;
    if (key === 'http_headers' || key.startsWith('http_headers.')) return true;
    if (key === 'query_params') return inlinePairs(value).some(([name, v]) => !safeQueryParam(name, v));
    const sub = /^query_params\.(.+)$/.exec(key);
    if (sub) return !safeQueryParam(unquote(sub[1]), unquote(value));
    return /bearer|token|secret|password/i.test(key) || SECRET_VALUE.test(unquote(value));
}

/**
 * Query parameters written one per line (`query_params."api-version" = "…"`, or under a `[….query_params]` table),
 * passed back as the one inline table codex reads from `-c`. credentialIn has already refused any but `api-version`.
 */
function dottedQueryParams(ofProvider: ReadonlyArray<readonly [string, string]>, table: string | undefined): Array<[string, string]> {
    const pairs = ofProvider.filter(([key]) => key.startsWith('query_params.')).map(([key, value]) => `${JSON.stringify(unquote(key.slice('query_params.'.length)))} = ${JSON.stringify(unquote(value))}`);
    return table && pairs.length ? [[`${table}query_params`, `{ ${pairs.join(', ')} }`]] : [];
}

/** A query parameter Rigour may put on a command line: a known setting with a value that is not a credential's shape. */
function safeQueryParam(name: string, value: string): boolean {
    return SAFE_QUERY_PARAMS.has(name.toLowerCase()) && /^[\w.-]{1,40}$/.test(value) && !SECRET_VALUE.test(value);
}

/**
 * A URL with a user or password in it, a query parameter that names a key, a token, a secret or a signature, or a path
 * segment shaped like a key (`https://host/v1/sk-…`).
 */
function urlCarriesCredential(text: string): boolean {
    let url: URL;
    try {
        url = new URL(text);
    } catch {
        return /@|[?&][^=]*(key|token|secret|sig|auth|pass)/i.test(text) || text.split(/[/?#]/).some(part => SECRET_VALUE.test(part)); // not a URL Node reads: judged by its text
    }
    const segments = url.pathname.split('/').map(segment => { try { return decodeURIComponent(segment); } catch { return segment; } });
    return !!url.username || !!url.password || [...url.searchParams.keys()].some(name => /key|token|secret|sig|auth|pass|credential/i.test(name)) || segments.some(segment => SECRET_VALUE.test(segment));
}

/** A TOML `key = value` line's value, its trailing comment dropped when it is outside a string. */
function valueOf(raw: string): string {
    const text = raw.trim();
    const quoted = /^("(?:[^"\\]|\\.)*"|'[^']*')/.exec(text);
    return quoted ? quoted[1] : text.replace(/\s+#.*$/, '');
}

const unquote = (value: string) => (/^["']/.test(value) ? value.slice(1, -1) : value);

/** Every `table.key` → value in the model lines of `toml`. */
function settingsOf(toml: string, lines: string = modelSettings(toml)): Map<string, string> {
    const settings = new Map<string, string>();
    let table = '';
    for (const line of lines.split(/\r?\n/)) {
        const header = /^\s*\[\s*([^\]]+?)\s*\]\s*(#.*)?$/.exec(line)?.[1];
        if (header !== undefined) {
            table = `${header}.`;
            continue;
        }
        // A dotted key may quote a part (`query_params."api-version" = "…"`).
        const pair = /^\s*((?:[A-Za-z0-9_-]+|"[^"]+")(?:\.(?:[A-Za-z0-9_-]+|"[^"]+"))*)\s*=\s*(.+)$/.exec(line);
        if (pair) settings.set(`${table}${pair[1]}`, valueOf(pair[2]));
    }
    return settings;
}

/**
 * Every `table.key` → unquoted value in `codexHome`'s config.toml, all tables (profiles included), for working out
 * where Codex sends its calls (codex-endpoint.ts). Empty when there is no readable file.
 */
export function codexConfig(codexHome: string): Map<string, string> {
    try {
        const toml = fs.readFileSync(path.join(codexHome, 'config.toml'), 'utf8');
        return new Map([...settingsOf(toml, toml)].map(([key, value]) => [key.replace(/"/g, ''), unquote(value)]));
    } catch {
        return new Map();
    }
}

/**
 * The provider id Codex uses with a config (`codexConfig`): the selected profile's (`profile = "x"` picks
 * `[profiles.x]`), else the top level's, else openai. The one resolver for both the offline check (codex-endpoint.ts)
 * and the provider a judge that runs code is given on its command line (`codexModel`), so the two cannot disagree.
 */
export function codexProvider(config: Map<string, string>): { id: string; via: string; profile?: string } {
    // The selected profile is returned whether or not it names a provider: it can set the model alone.
    const profile = config.get('profile');
    const selected = profile ? { profile } : {};
    const fromProfile = profile ? config.get(`profiles.${profile}.model_provider`) : undefined;
    if (fromProfile) return { id: fromProfile, via: `profiles.${profile}.model_provider`, ...selected };
    const top = config.get('model_provider');
    return top ? { id: top, via: 'model_provider', ...selected } : { id: 'openai', via: 'Codex default', ...selected };
}

/**
 * A read-only codex judge's model settings. It runs with --ignore-user-config too: with its config.toml, a repository the
 * person trusts (their own checkout, or a worktree of it) has its committed .codex/config.toml loaded, whose MCP server
 * commands run outside the sandbox (verified on codex-cli 0.173.0; neither `-c projects={}` nor marking the path
 * untrusted with `-c` stops it). So the person's model and provider are passed back as overrides, as for run_code, or the
 * judge is refused when the provider carries credentials Rigour won't put on a command line.
 */
function codexReadOnly(codexHome: string): { overrides: string[] } | { refused: string } {
    const settings = codexModel(codexHome);
    if (!settings.credentials) return { overrides: settings.overrides };
    return { refused: `codex judge refused: ${settings.refused}, and with its config.toml a trusted repository's .codex/config.toml would run its commands on this machine` };
}

/**
 * The overrides, the model, and the chosen provider's key variable, or why run_code is refused, from `codexHome`. The
 * provider is the one `codexProvider` resolves, a profile's included: the judge runs with --ignore-user-config, so a
 * provider left out here would make it call OpenAI.
 */
export function codexModel(codexHome: string): CodexModel {
    let settings: Map<string, string>;
    let config: Map<string, string>;
    try {
        const toml = fs.readFileSync(path.join(codexHome, 'config.toml'), 'utf8');
        settings = settingsOf(toml);
        config = codexConfig(codexHome);
    } catch {
        return { overrides: [] };
    }
    const resolved = codexProvider(config);
    const fromProfile = resolved.profile ? config.get(`profiles.${resolved.profile}.model`) : undefined;
    const model = fromProfile ? JSON.stringify(fromProfile) : settings.get('model');
    const provider = resolved.via === 'Codex default' ? undefined : JSON.stringify(resolved.id);
    const table = provider ? `model_providers.${unquote(provider)}.` : undefined;
    const ofProvider = [...settings].filter(([key]) => table && key.startsWith(table)).map(([key, value]) => [key.slice(table!.length), value] as const);
    const baseUrl = ofProvider.find(([key]) => key === 'base_url')?.[1];
    if (ofProvider.some(([key, value]) => credentialIn(key, value)) || (baseUrl && urlCarriesCredential(unquote(baseUrl)))) {
        return { overrides: [], refused: "codex's provider config carries credentials Rigour won't put on a command line", credentials: true };
    }
    const pass: Array<[string, string]> = [
        ...(model ? [['model', model] as [string, string]] : []),
        ...(provider ? [['model_provider', provider] as [string, string]] : []),
        ...ofProvider.filter(([key]) => PROVIDER_KEYS.has(key.split('.')[0]) && !key.startsWith('query_params.')).map(([key, value]) => [`${table}${key}`, value] as [string, string]),
        ...dottedQueryParams(ofProvider, table),
        ...LOGIN_KEYS.flatMap(key => (config.has(key) ? [[key, JSON.stringify(config.get(key))] as [string, string]] : [])),
    ];
    const keyVariable = ofProvider.find(([key]) => key === 'env_key')?.[1];
    // A key variable that names something other than a model login is never kept for a judge that runs code (judge-env.ts).
    const notALogin = keyVariable ? loginVariableRefusal('codex', unquote(keyVariable)) : undefined;
    const found = {
        overrides: pass.flatMap(([key, value]) => ['-c', `${key}=${value}`]),
        ...(model ? { model: unquote(model) } : {}),
        ...(keyVariable ? { keyVariable: unquote(keyVariable) } : {}),
    };
    // Refused for running code only: a read-only judge keeps its environment, so the overrides still serve it.
    return notALogin ? { ...found, refused: `codex's provider env_key is not kept for a judge that runs code: ${notALogin}` } : found;
}
