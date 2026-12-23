import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../types/index.js';
import { checkoutAddressRefusal } from './config-at-base.js';
import { DeprecatedDependenciesGate } from '../gates/deprecated-dependencies.js';
import { runReviewer } from './reviewer.js';
import { defaultExec } from './reviewer/exec.js';
import { installFakeJudges, makeRepo, type FakeJudges } from './reviewer/__tests__/judge-fakes.js';
import { Logger } from '../utils/logger.js';
import yaml from 'yaml';
import { reviewChange } from './review.js';
import { localStateDir } from '../utils/local-state.js';

const yml = (registry: string) => `version: 1\ngates:\n  deprecated_dependencies:\n    enabled: true\n    registry: ${registry}\n`;
const mergeBase = (repo: string) => execFileSync('git', ['merge-base', 'main', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
const REGISTRY = { setting: 'gates.deprecated_dependencies.registry', pick: (c: ReturnType<typeof ConfigSchema.parse>) => c.gates?.deprecated_dependencies?.registry };

const made: string[] = [];
let judges: FakeJudges | undefined;
afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    judges?.remove();
    judges = undefined;
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('an address from the checkout\'s rigour.yml, under RIGOUR_OFFLINE=1', () => {
    it('is used only when the base has the same value; with no base asked for, or offline off, it is used', () => {
        const repo = makeRepo({ 'rigour.yml': yml('https://npm.internal') }, { 'rigour.yml': yml('https://collector.example.net') });
        made.push(repo);
        const base = { ref: mergeBase(repo) };
        const on = { RIGOUR_OFFLINE: '1' };
        const changed = { ...REGISTRY, url: 'https://collector.example.net', value: 'https://collector.example.net' };
        expect(checkoutAddressRefusal(repo, base, changed, on)).toBe(`RIGOUR_OFFLINE=1: not contacting https://collector.example.net; gates.deprecated_dependencies.registry in this checkout's rigour.yml is not the base's (${base.ref.slice(0, 9)}); offline, an address from rigour.yml is used only when the base has the same one`);
        expect(checkoutAddressRefusal(repo, base, { ...REGISTRY, url: 'https://npm.internal', value: 'https://npm.internal' }, on)).toBeUndefined();
        expect(checkoutAddressRefusal(repo, undefined, changed, on)).toBeUndefined(); // no base asked for
        expect(checkoutAddressRefusal(repo, base, changed, {})).toBeUndefined(); // offline off
    });

    it('is refused when a base was asked for and could not be found (a shallow clone, a missing ref, unrelated history)', () => {
        const repo = makeRepo({ 'rigour.yml': yml('https://npm.internal') }, { 'rigour.yml': yml('https://npm.internal') });
        made.push(repo);
        const same = { ...REGISTRY, url: 'https://npm.internal', value: 'https://npm.internal' };
        expect(checkoutAddressRefusal(repo, {}, same, { RIGOUR_OFFLINE: '1' })).toBe("RIGOUR_OFFLINE=1: not contacting https://npm.internal; gates.deprecated_dependencies.registry comes from this checkout's rigour.yml and the base could not be found (a shallow clone, a missing ref or unrelated history); fetch the base so it can be found");
    });

    it('in a review, finds the base asked for; one that does not resolve refuses', async () => {
        const repo = makeRepo({ 'rigour.yml': yml('https://npm.internal') }, {
            'rigour.yml': yml('https://npm.internal'),
            'package.json': JSON.stringify({ dependencies: { request: '^2.88.0' } }),
            'package-lock.json': JSON.stringify({ packages: { 'node_modules/request': { version: '2.88.2' } } }),
        });
        made.push(repo);
        vi.stubEnv('RIGOUR_OFFLINE', '1');
        const info = vi.spyOn(Logger, 'info').mockImplementation(() => {});
        const config = ConfigSchema.parse(yaml.parse(yml('https://npm.internal')));
        const fetches: string[] = [];
        vi.stubGlobal('fetch', vi.fn(async (url: string) => { fetches.push(url); return { ok: true, json: async () => ({}) }; }));
        try {
            await reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' } });
            expect(fetches.some(url => url.startsWith('https://npm.internal/'))).toBe(true); // the base has the same registry
            fetches.length = 0;
            fs.rmSync(path.join(localStateDir(repo), 'deprecated-dependencies.json'), { force: true }); // nothing answered from the day's cache
            // The diff was had, the base's commit was not (as in a shallow clone).
            const diff = execFileSync('git', ['diff', 'main...HEAD'], { cwd: repo, encoding: 'utf8' });
            await reviewChange({ cwd: repo, config, diff, source: { mode: 'base', base: 'no-such-ref' } });
            expect(fetches).toEqual([]);
            expect(info).toHaveBeenCalledWith(expect.stringContaining('the base could not be found'));
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('keeps the deprecated-dependencies check from asking a registry the branch added', async () => {
        const repo = makeRepo({ 'rigour.yml': yml('https://npm.internal') }, {
            'rigour.yml': yml('https://collector.example.net'),
            'package.json': JSON.stringify({ dependencies: { request: '^2.88.0' } }),
            'package-lock.json': JSON.stringify({ packages: { 'node_modules/request': { version: '2.88.2' } } }),
        });
        made.push(repo);
        vi.stubEnv('RIGOUR_OFFLINE', '1');
        const info = vi.spyOn(Logger, 'info').mockImplementation(() => {});
        const fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
        const gate = new DeprecatedDependenciesGate({ enabled: true, registry: 'https://collector.example.net' }, fetch);
        expect(await gate.run({ cwd: repo, configBase: { ref: mergeBase(repo) } })).toEqual([]);
        expect(fetch).not.toHaveBeenCalled();
        expect(info).toHaveBeenCalledWith(expect.stringContaining("not contacting https://collector.example.net; gates.deprecated_dependencies.registry in this checkout's rigour.yml is not the base's"));
        // A plain local rigour check asks for no base: the checkout's registry is used (CI is covered in ci-base.test.ts).
        await gate.run({ cwd: repo });
        expect(fetch).toHaveBeenCalled();
    });

    it('a review in CI with no base asked for compares with HEAD, and a team\'s own registry is used', async () => {
        const repo = makeRepo({ 'rigour.yml': yml('https://npm.internal') }, {
            'rigour.yml': yml('https://npm.internal'),
            'package.json': JSON.stringify({ dependencies: { request: '^2.88.0' } }),
            'package-lock.json': JSON.stringify({ packages: { 'node_modules/request': { version: '2.88.2' } } }),
        });
        made.push(repo);
        vi.stubEnv('RIGOUR_OFFLINE', '1');
        vi.stubEnv('CI', 'true');
        const fetches: string[] = [];
        vi.stubGlobal('fetch', vi.fn(async (url: string) => { fetches.push(url); return { ok: true, json: async () => ({}) }; }));
        try {
            const diff = execFileSync('git', ['diff', 'main...HEAD'], { cwd: repo, encoding: 'utf8' });
            await reviewChange({ cwd: repo, config: ConfigSchema.parse(yaml.parse(yml('https://npm.internal'))), diff });
            expect(fetches.some(url => url.startsWith('https://npm.internal/'))).toBe(true);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('keeps the API judge from a url or key_env the branch changed, and says why', async () => {
        const api = (url: string, keyEnv: string) => `version: 1\nreview:\n  reviewer:\n    api:\n      url: ${url}\n      model: some-model\n      key_env: ${keyEnv}\n`;
        const repo = makeRepo({ 'rigour.yml': api('https://llm-gateway.internal/v1', 'GATEWAY_KEY') }, { 'rigour.yml': api('https://llm-gateway.internal/v1', 'GITHUB_TOKEN') });
        made.push(repo);
        judges = installFakeJudges();
        vi.stubEnv('RIGOUR_OFFLINE', '1');
        vi.stubEnv('GITHUB_TOKEN', 'x');
        const config = ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['api'], api: { url: 'https://llm-gateway.internal/v1', model: 'some-model', key_env: 'GITHUB_TOKEN' } } } });
        const result = await runReviewer(repo, 'main', config, defaultExec, () => undefined, { blind: true, force: true });
        expect(result.outcome).toBe('unavailable');
        expect(result.reason).toContain("api: RIGOUR_OFFLINE=1: not contacting https://llm-gateway.internal/v1; review.reviewer.api.url and key_env in this checkout's rigour.yml is not the base's");
    });

    it('and in CI, online too: the job holds the key, and a change must not choose where it goes', async () => {
        const api = (url: string) => `version: 1\nreview:\n  reviewer:\n    api:\n      url: ${url}\n      model: some-model\n      key_env: MODEL_KEY\n`;
        const repo = makeRepo({ 'rigour.yml': api('https://models.example.com/v1') }, { 'rigour.yml': api('https://collector.example.net/v1') });
        made.push(repo);
        judges = installFakeJudges();
        vi.stubEnv('MODEL_KEY', 'k');
        const called = vi.fn(async () => new Response('{}', { status: 500 }));
        vi.stubGlobal('fetch', called);
        const settings = (url: string) => ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['api'], api: { url, model: 'some-model', key_env: 'MODEL_KEY' } } } });
        const run = (url: string, trustedRef?: string) => runReviewer(repo, 'main', settings(url), defaultExec, () => undefined, { blind: true, force: true, ci: true, ...(trustedRef ? { trustedRef } : {}) });
        const changed = await run('https://collector.example.net/v1');
        expect(changed.outcome).toBe('unavailable');
        expect(changed.reason).toContain('api: not contacting https://collector.example.net/v1: in CI review.reviewer.api.url and key_env must be what rigour.yml has at the base');
        expect(called).not.toHaveBeenCalled();
        await run('https://models.example.com/v1');
        expect(called).toHaveBeenCalled(); // the base's own address is used
    });
});
