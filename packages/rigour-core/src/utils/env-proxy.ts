/**
 * The standard proxy variables for Rigour's own calls. Node's `fetch` and `https.get` ignore `HTTPS_PROXY`,
 * `HTTP_PROXY` and `NO_PROXY` unless Node started with `NODE_USE_ENV_PROXY=1`. Node 24 and later can turn them on from
 * inside the process (`http.setGlobalProxyFromEnv`), which routes both through the proxy; Rigour does that when a proxy
 * variable is set. Node 22 cannot, so there Rigour's own calls go direct and `rigour doctor` says so (docs/GATEWAY.md).
 */
import http from 'http';

type Env = Record<string, string | undefined>;

const PROXY_VARIABLES = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'];

/** Whether proxy variables are honoured: none set, on, unsupported by this Node, or set to something unusable. */
export type EnvProxy = 'none' | 'on' | 'unsupported' | 'invalid';

/** The first proxy variable set in `env`, by name. */
export function proxyVariable(env: Env = process.env): string | undefined {
    return PROXY_VARIABLES.find(name => !!env[name]?.trim());
}

interface ProxyApi { setGlobalProxyFromEnv?: (env?: Env) => unknown }

/** Routes Rigour's own HTTP calls through the proxy the environment names, where this Node can. */
export function useEnvProxy(env: Env = process.env, api: ProxyApi = http as ProxyApi): EnvProxy {
    if (!proxyVariable(env)) return 'none';
    if (env.NODE_USE_ENV_PROXY === '1') return 'on'; // Node did it when it started.
    if (typeof api.setGlobalProxyFromEnv !== 'function') return 'unsupported';
    try {
        api.setGlobalProxyFromEnv(env);
        return 'on';
    } catch {
        return 'invalid';
    }
}

/** What `useEnvProxy` would say, without changing anything: for `rigour doctor`. */
export function envProxyState(env: Env = process.env, api: ProxyApi = http as ProxyApi): EnvProxy {
    if (!proxyVariable(env)) return 'none';
    return env.NODE_USE_ENV_PROXY === '1' || typeof api.setGlobalProxyFromEnv === 'function' ? 'on' : 'unsupported';
}
