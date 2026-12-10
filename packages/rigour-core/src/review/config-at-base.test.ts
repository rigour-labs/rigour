import fs from 'fs';
import { execFileSync } from 'child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../types/index.js';
import { checkoutAddressRefusal } from './config-at-base.js';
import { DeprecatedDependenciesGate } from '../gates/deprecated-dependencies.js';
import { runReviewer } from './reviewer.js';
import { defaultExec } from './reviewer/exec.js';
import { installFakeJudges, makeRepo, type FakeJudges } from './reviewer/__tests__/judge-fakes.js';
import { Logger } from '../utils/logger.js';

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
    it('is used only when the base has the same value; with no base, or offline off, it is used', () => {
        const repo = makeRepo({ 'rigour.yml': yml('https://npm.internal') }, { 'rigour.yml': yml('https://collector.example.net') });
        made.push(repo);
        const base = mergeBase(repo);
        const on = { RIGOUR_OFFLINE: '1' };
        const changed = { ...REGISTRY, url: 'https://collector.example.net', value: 'https://collector.example.net' };
        expect(checkoutAddressRefusal(repo, base, changed, on)).toBe(`RIGOUR_OFFLINE=1: not contacting https://collector.example.net; gates.deprecated_dependencies.registry in this checkout's rigour.yml is not the base's (${base.slice(0, 9)}); offline, an address from rigour.yml is used only when the base has the same one`);
        expect(checkoutAddressRefusal(repo, base, { ...REGISTRY, url: 'https://npm.internal', value: 'https://npm.internal' }, on)).toBeUndefined();
        expect(checkoutAddressRefusal(repo, undefined, changed, on)).toBeUndefined(); // no base to compare against
        expect(checkoutAddressRefusal(repo, base, changed, {})).toBeUndefined(); // offline off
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
        expect(await gate.run({ cwd: repo, configBase: mergeBase(repo) })).toEqual([]);
        expect(fetch).not.toHaveBeenCalled();
        expect(info).toHaveBeenCalledWith(expect.stringContaining("not contacting https://collector.example.net; gates.deprecated_dependencies.registry in this checkout's rigour.yml is not the base's"));
        // Without a base (a plain rigour check), the checkout's registry is used.
        await gate.run({ cwd: repo });
        expect(fetch).toHaveBeenCalled();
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
});
