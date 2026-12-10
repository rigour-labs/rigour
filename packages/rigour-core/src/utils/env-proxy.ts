/**
 * The standard proxy variables for Rigour's own calls. Node's `fetch` and `https.get` ignore `HTTPS_PROXY`,
 * `HTTP_PROXY` and `NO_PROXY` unless Node started with `NODE_USE_ENV_PROXY=1`. Node 24 and later can turn them on from
 * inside the process (`http.setGlobalProxyFromEnv`), which routes both through the proxy; Rigour does that when a proxy
 * variable is set, always bypassing this machine (localhost, 127.0.0.1, ::1), so a local API judge, Ollama or LM
 * Studio keeps working behind a proxy. Node 22 cannot, so there Rigour's own calls go direct and `rigour doctor` says
 * so (docs/GATEWAY.md).
 */
import http from 'http';

type Env = Record<string, string | undefined>;

const PROXY_VARIABLES = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'];
/** This machine, never sent through a proxy. Node 24's fetch matches IPv6 only in brackets, so both forms. */
const LOOPBACK = ['localhost', '127.0.0.1', '::1', '[::1]'];

/** Whether proxy variables are honoured: none set, on, unsupported by this Node, or set to something unusable. */
export type EnvProxy = 'none' | 'on' | 'unsupported' | 'invalid';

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

/** The major version of the Node running, or of `version`. */
function nodeMajor(version: string = process.versions.node): number {
    return Number(version.split('.')[0]) || 0;
}

/** What Rigour can do with the proxy variables on this Node, without changing anything. */
export function envProxyState(env: Env = process.env, api: ProxyApi = http as ProxyApi, node: string = process.versions.node): EnvProxy {
    if (!proxyVariable(env)) return 'none';
    if (!proxiesValid(env)) return 'invalid';
    if (typeof api.setGlobalProxyFromEnv === 'function') return 'on';
    // NODE_USE_ENV_PROXY is honoured from Node 24 on; an earlier Node ignores it (verified on 22.19).
    return env.NODE_USE_ENV_PROXY === '1' && nodeMajor(node) >= 24 ? 'on' : 'unsupported';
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
