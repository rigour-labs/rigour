import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { rigourUserDir } from '@rigour-labs/core';
import { checkForUpdates } from './version.js';

describe('the update check', () => {
    afterEach(() => { vi.unstubAllGlobals(); });

    it('never asks the registry in CI, in an agent hook, or when the person opted out', async () => {
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);
        const review = ['node', 'rigour', 'review'];
        for (const env of [{ RIGOUR_UPDATE_CHECK: '0' }, { DO_NOT_TRACK: '1' }, { DO_NOT_TRACK: 'yes' }, { RIGOUR_OFFLINE: '1' }, { CI: 'true' }, { GITHUB_ACTIONS: 'true' }]) {
            expect(await checkForUpdates('1.0.0', env, review)).toBeNull();
        }
        expect(await checkForUpdates('1.0.0', {}, ['node', 'rigour', 'hooks', 'check'])).toBeNull(); // an agent hook on every edit
        expect(fetch).not.toHaveBeenCalled();
    });

    it('asks once a day for a person at a terminal', async () => {
        const fetch = vi.fn(async () => new Response(JSON.stringify({ version: '9.0.0' })));
        vi.stubGlobal('fetch', fetch);
        expect(await checkForUpdates('1.0.0', {}, ['node', 'rigour', 'review'])).toMatchObject({ hasUpdate: true, latestVersion: '9.0.0' });
        expect(await checkForUpdates('1.0.0', {}, ['node', 'rigour', 'review'])).toMatchObject({ latestVersion: '9.0.0' });
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});

describe('which version is newer', () => {
    afterEach(() => { vi.unstubAllGlobals(); });

    /** Whether the update check calls `latest` newer than `current`, the registry asked afresh each time. */
    async function newer(current: string, latest: string): Promise<boolean | undefined> {
        fs.rmSync(path.join(rigourUserDir(), 'version-cache.json'), { force: true });
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ version: latest }))));
        return (await checkForUpdates(current, {}, ['node', 'rigour', 'review']))?.hasUpdate;
    }

    it('reads a prerelease as before its release, never as a number that does not parse', async () => {
        expect(await newer('7.6.0-rc.1', '7.6.0')).toBe(true); // an rc user is told about the release
        expect(await newer('7.6.0-rc.1', '7.5.1')).toBe(false); // latest on npm is older than the rc
        expect(await newer('7.6.0', '7.6.0-rc.1')).toBe(false);
        expect(await newer('7.6.0-rc.1', '7.6.0-rc.2')).toBe(true);
        expect(await newer('7.6.0-rc.2', '7.6.0-rc.10')).toBe(true);
        expect(await newer('7.6.0-rc.10', '7.6.0-rc.2')).toBe(false);
        expect(await newer('7.6.0-beta.1', '7.6.0-rc.1')).toBe(true);
        expect(await newer('7.6.0-rc', '7.6.0-rc.1')).toBe(true);
    });

    it('compares releases part by part, and ignores a leading v and build metadata', async () => {
        expect(await newer('7.5.1', '7.6.0')).toBe(true);
        expect(await newer('7.10.0', '7.9.9')).toBe(false);
        expect(await newer('v7.5.1', '7.5.2+build.5')).toBe(true);
        expect(await newer('7.5.1', '7.5.1')).toBe(false);
        expect(await newer('7.5.1', 'not-a-version')).toBe(false);
    });
});
