import http from 'http';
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

    it('turns the proxy on where Node can, always bypassing this machine and keeping the bypass already given', () => {
        const api = { setGlobalProxyFromEnv: vi.fn() };
        expect(useEnvProxy(PROXY, api)).toBe('on');
        expect(api.setGlobalProxyFromEnv).toHaveBeenCalledWith({ ...PROXY, NO_PROXY: 'localhost,127.0.0.1,::1,[::1]', no_proxy: 'localhost,127.0.0.1,::1,[::1]' });
        api.setGlobalProxyFromEnv.mockClear();
        useEnvProxy({ ...PROXY, no_proxy: '.internal, localhost' }, api);
        expect(api.setGlobalProxyFromEnv.mock.calls[0][0].NO_PROXY).toBe('.internal,localhost,127.0.0.1,::1,[::1]');
    });

    it('replaces the setting Node made from NODE_USE_ENV_PROXY=1 with one that bypasses this machine', () => {
        const api = { setGlobalProxyFromEnv: vi.fn() };
        expect(useEnvProxy({ ...PROXY, NODE_USE_ENV_PROXY: '1' }, api)).toBe('on');
        expect(api.setGlobalProxyFromEnv).toHaveBeenCalledTimes(1);
    });

    it('reports an invalid proxy value, and "on" from NODE_USE_ENV_PROXY only on a Node that honours it', () => {
        expect(envProxyState({ HTTPS_PROXY: 'not a url' }, { setGlobalProxyFromEnv: vi.fn() })).toBe('invalid');
        expect(envProxyState({ HTTP_PROXY: 'socks5://proxy.internal:1080' }, { setGlobalProxyFromEnv: vi.fn() })).toBe('invalid');
        expect(useEnvProxy({ HTTPS_PROXY: 'not a url' }, { setGlobalProxyFromEnv: vi.fn() })).toBe('invalid');
        expect(envProxyState(PROXY, {}, '22.19.0')).toBe('unsupported');
        expect(envProxyState({ ...PROXY, NODE_USE_ENV_PROXY: '1' }, {}, '22.19.0')).toBe('unsupported');
        // Honoured for fetch and http from 22.21 and 24.5; 24.3 honours it for fetch only.
        expect(envProxyState({ ...PROXY, NODE_USE_ENV_PROXY: '1' }, {}, '24.3.0')).toBe('unsupported');
        const loopback = { NO_PROXY: 'localhost,127.0.0.1,::1' };
        for (const node of ['22.21.0', '22.22.1', '24.5.0', '24.13.0']) {
            // No setter on these: this machine stays direct only when NO_PROXY, set before Node started, says so.
            expect(envProxyState({ ...PROXY, NODE_USE_ENV_PROXY: '1' }, {}, node), node).toBe('on-loopback-proxied');
            expect(envProxyState({ ...PROXY, NODE_USE_ENV_PROXY: '1', ...loopback }, {}, node), node).toBe('on');
            expect(useEnvProxy({ ...PROXY, NODE_USE_ENV_PROXY: '1', ...loopback }, {}, node), node).toBe('on');
        }
        expect(envProxyState({}, {})).toBe('none');
    });

    it.runIf(typeof (http as { setGlobalProxyFromEnv?: unknown }).setGlobalProxyFromEnv === 'function')('sends a request to this machine direct, with a proxy set and no NO_PROXY (this Node)', async () => {
        const local = http.createServer((_q, r) => r.end('direct'));
        const proxy = http.createServer((_q, r) => r.end('via-proxy'));
        await Promise.all([new Promise<void>(done => local.listen(0, '127.0.0.1', done)), new Promise<void>(done => proxy.listen(0, '127.0.0.1', done))]);
        const port = (server: http.Server) => (server.address() as { port: number }).port;
        const state = useEnvProxy({ HTTP_PROXY: `http://127.0.0.1:${port(proxy)}` });
        try {
            expect(state).toBe('on');
            for (const host of ['127.0.0.1', 'localhost']) expect(await (await fetch(`http://${host}:${port(local)}/`)).text(), host).toBe('direct');
        } finally {
            (http as unknown as { setGlobalProxyFromEnv: (env: object) => unknown }).setGlobalProxyFromEnv({});
            local.close();
            proxy.close();
        }
    });
});
