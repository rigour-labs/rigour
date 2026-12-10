import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { offlineReviewerRefusal, reviewerEndpoint } from './reviewer-endpoint.js';
import { safeAddress, withoutTrailingSlashes } from '../../utils/url-display.js';
import { codexEndpoint } from './codex-endpoint.js';
import { codexModel } from './codex-model.js';

const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true }); });

/** A Codex home whose config.toml chooses `provider`, with the given table. */
function codexHome(toml: string): string {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
    homes.push(home);
    fs.writeFileSync(path.join(home, 'config.toml'), toml);
    return home;
}

describe("each reviewer CLI's endpoint", () => {
    it('claude: the vendor by default, a gateway with ANTHROPIC_BASE_URL, the cloud with a provider switch', () => {
        expect(reviewerEndpoint('claude', {})).toEqual({ address: 'api.anthropic.com', vendor: true, via: 'Claude Code default' });
        expect(reviewerEndpoint('claude', { ANTHROPIC_BASE_URL: 'https://llm-gateway.internal/anthropic/' })).toEqual({ address: 'https://llm-gateway.internal/anthropic', vendor: false, via: 'ANTHROPIC_BASE_URL' });
        expect(reviewerEndpoint('claude', { CLAUDE_CODE_USE_BEDROCK: '1' })).toEqual({ address: 'Amazon Bedrock', vendor: false, via: 'CLAUDE_CODE_USE_BEDROCK' });
        expect(reviewerEndpoint('claude', { CLAUDE_CODE_USE_VERTEX: '1', ANTHROPIC_VERTEX_BASE_URL: 'https://vertex-proxy.internal' })).toMatchObject({ address: 'https://vertex-proxy.internal', vendor: false });
        expect(reviewerEndpoint('claude', { CLAUDE_CODE_USE_FOUNDRY: '1' })).toMatchObject({ address: 'Microsoft Foundry', vendor: false });
        expect(reviewerEndpoint('claude', { CLAUDE_CODE_USE_BEDROCK: '0' })).toMatchObject({ vendor: true });
    });

    it("codex: the vendor by default, its chosen provider's base_url when it has one", () => {
        expect(reviewerEndpoint('codex', { CODEX_HOME: codexHome('model = "gpt-5"\n') })).toMatchObject({ address: 'api.openai.com', vendor: true });
        const gateway = codexHome('model_provider = "gateway"\n[model_providers.gateway]\nname = "gateway"\nbase_url = "https://llm-gateway.internal/v1"\nenv_key = "GATEWAY_KEY"\n');
        expect(reviewerEndpoint('codex', { CODEX_HOME: gateway })).toMatchObject({ address: 'https://llm-gateway.internal/v1', vendor: false });
        // The judge's own Codex home (a profile's) is the one read.
        expect(reviewerEndpoint('codex', { CODEX_HOME: '/nowhere' }, { CODEX_HOME: gateway })).toMatchObject({ vendor: false });
    });

    it("treats a base URL on the vendor's own domain as the vendor, whatever variable named it", () => {
        expect(reviewerEndpoint('claude', { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' })).toMatchObject({ vendor: true });
        expect(reviewerEndpoint('claude', { CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_BEDROCK_BASE_URL: 'https://api.anthropic.com/' })).toMatchObject({ vendor: true });
        expect(reviewerEndpoint('codex', { CODEX_HOME: codexHome('model_provider = "gw"\n[model_providers.gw]\nbase_url = "https://api.openai.com/v1"\n') })).toMatchObject({ vendor: true });
        expect(reviewerEndpoint('codex', { CODEX_HOME: codexHome('model_provider = "gw"\n[model_providers.gw]\nbase_url = "https://chatgpt.com/backend-api/codex"\n') })).toMatchObject({ vendor: true });
        expect(reviewerEndpoint('codex', { CODEX_HOME: codexHome(''), OPENAI_BASE_URL: 'https://api.openai.com/v1' })).toMatchObject({ vendor: true });
    });

    it("reads Claude Code's switches as Claude Code does: 1, true, yes or on, in any case; anything else is off", () => {
        for (const value of ['1', 'true', 'TRUE', 'yes', 'On', ' on ']) expect(reviewerEndpoint('claude', { CLAUDE_CODE_USE_VERTEX: value }), value).toMatchObject({ vendor: false });
        for (const value of ['0', 'false', 'no', 'off', 'enabled', '2', '']) expect(reviewerEndpoint('claude', { CLAUDE_CODE_USE_VERTEX: value }), value).toMatchObject({ vendor: true });
    });

    it('resolves codex as Codex does: built-in ids cannot be overridden, a profile picks the provider, local servers are local', () => {
        // A [model_providers.openai] table is ignored by Codex (built-in providers cannot be overridden): still OpenAI.
        expect(reviewerEndpoint('codex', { CODEX_HOME: codexHome('model_provider = "openai"\n[model_providers.openai]\nbase_url = "https://llm-gateway.internal/v1"\n') })).toMatchObject({ address: 'api.openai.com', vendor: true });
        // OPENAI_BASE_URL moves the built-in openai provider.
        expect(reviewerEndpoint('codex', { CODEX_HOME: codexHome(''), OPENAI_BASE_URL: 'https://llm-gateway.internal/v1' })).toMatchObject({ address: 'https://llm-gateway.internal/v1', vendor: false });
        // A top-level profile picks [profiles.x].model_provider.
        const profiled = codexHome('profile = "work"\nmodel_provider = "openai"\n[profiles.work]\nmodel_provider = "gw"\n[model_providers.gw]\nbase_url = "https://llm-gateway.internal/v1"\n');
        expect(reviewerEndpoint('codex', { CODEX_HOME: profiled })).toMatchObject({ address: 'https://llm-gateway.internal/v1', vendor: false, via: expect.stringContaining('profiles.work') });
        // Local built-ins are this machine, allowed offline.
        for (const [id, port] of [['ollama', '11434'], ['oss', '11434'], ['lmstudio', '1234']]) {
            const home = codexHome(`model_provider = "${id}"\n`);
            expect(reviewerEndpoint('codex', { CODEX_HOME: home }), id).toMatchObject({ address: `http://localhost:${port}/v1`, vendor: false });
            expect(offlineReviewerRefusal('codex', { RIGOUR_OFFLINE: '1', CODEX_HOME: home }), id).toBeUndefined();
        }
        // Amazon Bedrock, the company's own AWS account.
        expect(reviewerEndpoint('codex', { CODEX_HOME: codexHome('model_provider = "amazon-bedrock"\n') })).toMatchObject({ address: 'Amazon Bedrock', vendor: false });
    });

    it('gives a judge that runs code the provider the offline check approved: a profile\'s included', () => {
        const overridesOf = (home: string) => codexModel(home).overrides.filter((_, i, all) => all[i - 1] === '-c');
        const cases = [
            'profile = "work"\nmodel = "top-model"\nmodel_provider = "openai"\n[profiles.work]\nmodel = "gw-model"\nmodel_provider = "gw"\n[model_providers.gw]\nname = "gw"\nbase_url = "https://llm-gateway.internal/v1"\nenv_key = "GATEWAY_KEY"\n',
            'model_provider = "gw"\n[model_providers.gw]\nbase_url = "https://llm-gateway.internal/v1"\n',
        ];
        for (const toml of cases) {
            const home = codexHome(toml);
            const endpoint = codexEndpoint(home, {});
            const overrides = overridesOf(home);
            expect(endpoint.url).toBe('https://llm-gateway.internal/v1');
            expect(overrides).toContain('model_provider="gw"');
            expect(overrides).toContain(`model_providers.gw.base_url="${endpoint.url}"`);
        }
        expect(overridesOf(codexHome(cases[0]))).toContain('model="gw-model"');
        // A profile that sets only the model: the judge that runs code gets that model, as codex reading the profile does.
        const modelOnly = codexHome('profile = "fast"\nmodel = "top-model"\nmodel_provider = "gw"\n[profiles.fast]\nmodel = "fast-model"\n[model_providers.gw]\nbase_url = "https://llm-gateway.internal/v1"\n');
        expect(overridesOf(modelOnly)).toEqual(expect.arrayContaining(['model="fast-model"', 'model_provider="gw"']));
        expect(overridesOf(modelOnly)).not.toContain('model="top-model"');
        expect(codexEndpoint(modelOnly, {}).url).toBe('https://llm-gateway.internal/v1');
        // No provider set: neither names one, and codex uses openai in both.
        const plain = codexHome('model = "gpt-5"\n');
        expect(codexEndpoint(plain, {}).url).toBeUndefined();
        expect(overridesOf(plain).some(o => o.startsWith('model_provider'))).toBe(false);
    });

    it('drops trailing slashes in one pass: a URL from a branch\'s rigour.yml cannot make it slow', () => {
        const url = (n: number) => `https://llm-gateway.internal/${'/'.repeat(n)}x${'/'.repeat(n)}`;
        expect(safeAddress(url(10))).toMatch(/^https:\/\/llm-gateway\.internal\/+x$/);
        expect(withoutTrailingSlashes(`a${'/'.repeat(10)}b${'/'.repeat(10)}`)).toBe(`a${'/'.repeat(10)}b`);
        // The fastest of a few runs; twice the slashes in well under four times the time (the regex it replaced was
        // quadratic: 200,000 slashes took minutes), and a bound no busy runner reaches.
        const timed = (n: number) => Math.min(...[0, 1, 2].map(() => {
            const started = performance.now();
            safeAddress(url(n));
            withoutTrailingSlashes(url(n));
            return performance.now() - started;
        }));
        const small = timed(200_000);
        const large = timed(400_000);
        expect(large).toBeLessThan(1_000);
        expect(large / Math.max(small, 1)).toBeLessThan(3.5);
    });

    it('never shows a user, a password or a query', () => {
        expect(safeAddress('https://user:pa55@llm-gateway.internal/v1?key=abc#x')).toBe('https://llm-gateway.internal/v1');
        expect(safeAddress('not a url')).toBe('(not a URL)');
    });
});

describe('a reviewer CLI under RIGOUR_OFFLINE=1', () => {
    it('is refused when it calls its vendor, naming the address and the fix, and runs when it calls a gateway', () => {
        expect(offlineReviewerRefusal('claude', {})).toBeUndefined(); // offline off
        expect(offlineReviewerRefusal('claude', { RIGOUR_OFFLINE: '1' })).toBe('claude: RIGOUR_OFFLINE=1: not contacting api.anthropic.com; set ANTHROPIC_BASE_URL to your gateway, or CLAUDE_CODE_USE_BEDROCK / CLAUDE_CODE_USE_VERTEX / CLAUDE_CODE_USE_FOUNDRY');
        expect(offlineReviewerRefusal('claude', { RIGOUR_OFFLINE: '1', ANTHROPIC_BASE_URL: 'https://llm-gateway.internal' })).toBeUndefined();
        expect(offlineReviewerRefusal('codex', { RIGOUR_OFFLINE: '1', CODEX_HOME: codexHome('') })).toContain('choose a custom model provider whose base_url is your gateway');
        expect(offlineReviewerRefusal('cursor', { RIGOUR_OFFLINE: '1' })).toContain("not contacting Cursor's API");
        expect(offlineReviewerRefusal('api', { RIGOUR_OFFLINE: '1' })).toBeUndefined(); // its url is the team's
    });
});
