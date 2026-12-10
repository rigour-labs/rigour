/**
 * The standard proxy variables for Rigour's own calls. Node's `fetch` and `https.get` ignore `HTTPS_PROXY`,
 * `HTTP_PROXY` and `NO_PROXY` unless Node started with `NODE_USE_ENV_PROXY=1`. Node 24 and later can turn them on from
 * inside the process (`http.setGlobalProxyFromEnv`), which routes both through the proxy; Rigour does that when a proxy
 * variable is set, always bypassing this machine (localhost, 127.0.0.1, ::1), so a local API judge, Ollama or LM
 * Studio keeps working behind a proxy. Node 22 has no such call: from 22.21 a Node started with NODE_USE_ENV_PROXY=1
 * proxies by itself, and then only NO_PROXY, set before it started, keeps this machine direct; an earlier 22 goes
 * direct. `rigour doctor` says which (docs/GATEWAY.md).
 */
import http from 'http';

type Env = Record<string, string | undefined>;

const PROXY_VARIABLES = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'];
/** This machine, never sent through a proxy. Node 24's fetch matches IPv6 only in brackets, so both forms. */
const LOOPBACK = ['localhost', '127.0.0.1', '::1', '[::1]'];

/**
 * Whether proxy variables are honoured: none set; on; on but with calls to this machine sent through the proxy too
 * (Node 22.21+ started with NODE_USE_ENV_PROXY=1 and no loopback in NO_PROXY); unsupported by this Node; or set to
 * something unusable.
 */
export type EnvProxy = 'none' | 'on' | 'on-loopback-proxied' | 'unsupported' | 'invalid';

/** The first proxy variable set in `env`, by name. */
export function proxyVariable(env: Env = process.env): string | undefined {
    return PROXY_VARIABLES.find(name => !!env[name]?.trim());
}

interface ProxyApi { setGlobalProxyFromEnv?: (env?: Env) => unknown }

/** Whether every proxy variable set is an http or https URL, the only proxies Node accepts. */
function proxiesValid(env: Env): boolean {
    return PROXY_VARIABLES.every(name => {
        const value = env[name]?.trim();
        if (!value) return true;
        return URL.canParse(value) && ['http:', 'https:'].includes(new URL(value).protocol);
    });
}

/** `env` with this machine added to NO_PROXY (both spellings), keeping whatever bypass it already had. */
function withLoopbackBypass(env: Env): Env {
    const given = (env.NO_PROXY ?? env.no_proxy ?? '').split(',').map(entry => entry.trim()).filter(Boolean);
    const bypass = [...new Set([...given, ...LOOPBACK])].join(',');
    return { ...env, NO_PROXY: bypass, no_proxy: bypass };
}

/**
 * Whether this Node honours NODE_USE_ENV_PROXY=1 for both fetch and http: 22.21 and later on the 22 line, 24.5 and
 * later (Node's own documentation; 22.19 verified to ignore it). Earlier 24 releases honour it for fetch only, so not.
 */
function honoursEnvProxy(version: string): boolean {
    const [major, minor] = version.split('.').map(Number);
    if (major === 22) return minor >= 21;
    if (major === 24) return minor >= 5;
    return major > 24;
}

/** Whether NO_PROXY (either spelling) already sends this machine direct. */
function loopbackBypassed(env: Env): boolean {
    const given = (env.NO_PROXY ?? env.no_proxy ?? '').split(',').map(entry => entry.trim().toLowerCase());
    return given.includes('*') || ['localhost', '127.0.0.1'].every(host => given.includes(host)) && (given.includes('::1') || given.includes('[::1]'));
}

/** What Rigour can do with the proxy variables on this Node, without changing anything. */
export function envProxyState(env: Env = process.env, api: ProxyApi = http as ProxyApi, node: string = process.versions.node): EnvProxy {
    if (!proxyVariable(env)) return 'none';
    if (!proxiesValid(env)) return 'invalid';
    if (typeof api.setGlobalProxyFromEnv === 'function') return 'on';
    if (env.NODE_USE_ENV_PROXY !== '1' || !honoursEnvProxy(node)) return 'unsupported';
    // Node applied the proxy when it started, and this Node has no way to add this machine to the bypass afterwards.
    return loopbackBypassed(env) ? 'on' : 'on-loopback-proxied';
}

/** Routes Rigour's own HTTP calls through the proxy the environment names, where this Node can, never for this machine. */
export function useEnvProxy(env: Env = process.env, api: ProxyApi = http as ProxyApi, node: string = process.versions.node): EnvProxy {
    const state = envProxyState(env, api, node);
    if (state !== 'on' || typeof api.setGlobalProxyFromEnv !== 'function') return state;
    try {
        // Also when Node started with NODE_USE_ENV_PROXY=1: this replaces its setting with one that bypasses this machine.
        api.setGlobalProxyFromEnv(withLoopbackBypass(env));
        return 'on';
    } catch {
        return 'invalid';
    }
}
