import { describe, expect, it, vi } from 'vitest';
import { envProxyState, proxyVariable, useEnvProxy } from './env-proxy.js';

const PROXY = { HTTPS_PROXY: 'http://proxy.internal:3128' };

describe("Rigour's own calls through the environment's proxy", () => {
    it('does nothing without a proxy variable', () => {
        const api = { setGlobalProxyFromEnv: vi.fn() };
        expect(useEnvProxy({}, api)).toBe('none');
        expect(api.setGlobalProxyFromEnv).not.toHaveBeenCalled();
        expect(proxyVariable({ http_proxy: 'http://proxy.internal:3128' })).toBe('http_proxy');
    });

    it('turns the proxy on where Node can, with the environment it was given', () => {
        const api = { setGlobalProxyFromEnv: vi.fn() };
        expect(useEnvProxy(PROXY, api)).toBe('on');
        expect(api.setGlobalProxyFromEnv).toHaveBeenCalledWith(PROXY);
    });

    it('leaves it to Node when Node started with NODE_USE_ENV_PROXY=1', () => {
        const api = { setGlobalProxyFromEnv: vi.fn() };
        expect(useEnvProxy({ ...PROXY, NODE_USE_ENV_PROXY: '1' }, api)).toBe('on');
        expect(api.setGlobalProxyFromEnv).not.toHaveBeenCalled();
    });

    it('says when this Node cannot, and when the proxy value is unusable, never throwing', () => {
        expect(useEnvProxy(PROXY, {})).toBe('unsupported');
        expect(envProxyState(PROXY, {})).toBe('unsupported');
        expect(useEnvProxy({ HTTPS_PROXY: 'not a url' }, { setGlobalProxyFromEnv: () => { throw new Error('ERR_PROXY_INVALID_CONFIG'); } })).toBe('invalid');
        expect(envProxyState({}, {})).toBe('none');
    });
});
