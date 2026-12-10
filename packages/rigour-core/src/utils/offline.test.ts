import { describe, expect, it, vi } from 'vitest';
import { ghOfflineRefusal, githubOfflineRefusal, isOffline, OfflineRefused, offlineRefusal, refuseWhenOffline } from './offline.js';
import { defaultExec } from '../review/reviewer/exec.js';

describe('RIGOUR_OFFLINE', () => {
    it('is on for 1, true, yes or on, in any case, and off otherwise', () => {
        for (const value of ['1', 'true', 'YES', 'on', ' 1 ']) expect(isOffline({ RIGOUR_OFFLINE: value }), value).toBe(true);
        for (const value of [undefined, '', '0', 'false', 'off', 'no']) expect(isOffline({ RIGOUR_OFFLINE: value }), String(value)).toBe(false);
    });

    it('never contacts public GitHub, and allows a GitHub Enterprise host named by GH_HOST or GITHUB_API_URL', () => {
        const on = { RIGOUR_OFFLINE: '1' };
        expect(githubOfflineRefusal(on)).toBe('RIGOUR_OFFLINE=1: not contacting github.com; set GH_HOST or GITHUB_API_URL to your GitHub Enterprise host');
        expect(githubOfflineRefusal({ ...on, GITHUB_API_URL: 'https://api.github.com' })).toBeTruthy();
        expect(githubOfflineRefusal({ ...on, GH_HOST: 'github.com' })).toBeTruthy();
        expect(githubOfflineRefusal({ ...on, GH_HOST: 'github.internal' })).toBeUndefined();
        expect(githubOfflineRefusal({ ...on, GITHUB_API_URL: 'https://github.internal/api/v3' })).toBeUndefined();
        expect(githubOfflineRefusal({})).toBeUndefined();
        // gh's own local settings need no network.
        expect(ghOfflineRefusal(['auth', 'token'], on)).toBeUndefined();
        expect(ghOfflineRefusal(['pr', 'view'], on)).toBeTruthy();
    });

    it('does not start a gh call that would reach public GitHub: its caller reads the reason, at once', async () => {
        vi.stubEnv('RIGOUR_OFFLINE', '1');
        vi.stubEnv('GH_HOST', '');
        vi.stubEnv('GITHUB_API_URL', '');
        try {
            const started = Date.now();
            const run = await defaultExec('gh', ['api', 'repos/{owner}/{repo}/pulls'], { cwd: process.cwd(), timeoutMs: 60_000 });
            expect(run).toEqual({ exitCode: 1, stdout: '', stderr: expect.stringContaining('RIGOUR_OFFLINE=1: not contacting github.com') });
            expect(Date.now() - started).toBeLessThan(1000);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('refuses with one line naming the address and what allows it, only when on', () => {
        expect(offlineRefusal('api.github.com', 'set GITHUB_API_URL')).toBe('RIGOUR_OFFLINE=1: not contacting api.github.com; set GITHUB_API_URL');
        expect(() => refuseWhenOffline('api.github.com', 'set GITHUB_API_URL', { RIGOUR_OFFLINE: '1' })).toThrow(OfflineRefused);
        expect(() => refuseWhenOffline('api.github.com', 'set GITHUB_API_URL', {})).not.toThrow();
    });
});
