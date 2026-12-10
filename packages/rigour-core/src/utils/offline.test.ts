import { describe, expect, it } from 'vitest';
import { isOffline, OfflineRefused, offlineRefusal, refuseWhenOffline } from './offline.js';

describe('RIGOUR_OFFLINE', () => {
    it('is on for 1, true, yes or on, in any case, and off otherwise', () => {
        for (const value of ['1', 'true', 'YES', 'on', ' 1 ']) expect(isOffline({ RIGOUR_OFFLINE: value }), value).toBe(true);
        for (const value of [undefined, '', '0', 'false', 'off', 'no']) expect(isOffline({ RIGOUR_OFFLINE: value }), String(value)).toBe(false);
    });

    it('refuses with one line naming the address and what allows it, only when on', () => {
        expect(offlineRefusal('api.github.com', 'set GITHUB_API_URL')).toBe('RIGOUR_OFFLINE=1: not contacting api.github.com; set GITHUB_API_URL');
        expect(() => refuseWhenOffline('api.github.com', 'set GITHUB_API_URL', { RIGOUR_OFFLINE: '1' })).toThrow(OfflineRefused);
        expect(() => refuseWhenOffline('api.github.com', 'set GITHUB_API_URL', {})).not.toThrow();
    });
});
