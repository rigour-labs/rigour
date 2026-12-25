import { beforeEach, describe, expect, it, vi } from 'vitest';

const openaiCreate = vi.fn();
const anthropicCreate = vi.fn();

vi.mock('openai', () => ({
    default: class { chat = { completions: { create: openaiCreate } }; },
}));
vi.mock('@anthropic-ai/sdk', () => ({
    default: class { constructor(readonly options: unknown) {} messages = { create: anthropicCreate }; },
}));

const { CloudProvider } = await import('./cloud-provider.js');
const { priceTokens } = await import('./pricing.js');

beforeEach(() => {
    openaiCreate.mockReset();
    anthropicCreate.mockReset();
});

describe('CloudProvider', () => {
    it('names no model it cannot know: a provider without a default needs one', () => {
        expect(() => new CloudProvider('somecloud', 'k')).toThrow(/pass --model-name/);
        expect(() => new CloudProvider('somecloud', 'k', { modelName: 'x' })).not.toThrow();
    });

    it('sends Claude calls to a base URL when one is given', async () => {
        anthropicCreate.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } });
        const provider = new CloudProvider('claude', 'k', { modelName: 'claude-sonnet-5-5', baseUrl: 'https://gateway.example/anthropic' });
        await provider.setup();
        expect((provider as any).client.options).toMatchObject({ baseURL: 'https://gateway.example/anthropic' });
    });

    it('sends OpenRouter calls to OpenRouter, asking it to report their cost', async () => {
        openaiCreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
        const provider = new CloudProvider('openrouter', 'k', { modelName: 'anthropic/claude-sonnet-5.5' });
        await provider.setup();
        await provider.analyze('prompt');
        expect(openaiCreate.mock.calls[0][0]).toMatchObject({ usage: { include: true } });
    });

    it('passes the per-call timeout to the SDK request', async () => {
        anthropicCreate.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 10, output_tokens: 2 } });
        const provider = new CloudProvider('claude', 'k', { modelName: 'claude-sonnet-5-5' });
        await provider.setup();
        await provider.analyze('p', { timeout: 30_000 });
        expect(anthropicCreate.mock.calls[0][1]).toEqual({ timeout: 30_000 });
    });

    it('prices tokens at list price when the provider reports no cost', async () => {
        anthropicCreate.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1_000_000, output_tokens: 100_000 } });
        const provider = new CloudProvider('claude', 'k', { modelName: 'claude-sonnet-5-5' });
        await provider.setup();
        await provider.analyze('p');
        expect(provider.usage()).toEqual({ inputTokens: 1_000_000, outputTokens: 100_000, costUsd: 3 });
    });

    it('asks OpenRouter for its own cost, and uses it', async () => {
        openaiCreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 500, completion_tokens: 50, cost: 0.0123 } });
        const provider = new CloudProvider('openrouter', 'k', { baseUrl: 'https://openrouter.ai/api/v1', modelName: 'anthropic/claude-sonnet-5.5' });
        await provider.setup();
        await provider.analyze('p');
        expect(openaiCreate.mock.calls[0][0].usage).toEqual({ include: true });
        expect(provider.usage()).toEqual({ inputTokens: 500, outputTokens: 50, costUsd: 0.0123 });
    });

    it('sends no OpenRouter-only field to other endpoints, and reports no cost for an unpriced model', async () => {
        openaiCreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 500, completion_tokens: 50 } });
        const provider = new CloudProvider('openai', 'k', { modelName: 'some-new-model' });
        await provider.setup();
        await provider.analyze('p');
        expect(openaiCreate.mock.calls[0][0]).not.toHaveProperty('usage');
        expect(provider.usage()).toEqual({ inputTokens: 500, outputTokens: 50 });
    });
});

describe('CloudProvider offline', () => {
    it('refuses a provider\'s public API, naming it and the fix, and allows a gateway URL or this machine', async () => {
        vi.stubEnv('RIGOUR_OFFLINE', '1');
        try {
            await expect(new CloudProvider('claude', 'k').setup()).rejects.toThrow("RIGOUR_OFFLINE=1: not contacting api.anthropic.com; give your gateway as the API base URL (deep.apiBaseUrl in Rigour's settings");
            await expect(new CloudProvider('openai', 'k').setup()).rejects.toThrow('not contacting api.openai.com');
            await expect(new CloudProvider('custom', 'k', { modelName: 'm' }).setup()).rejects.toThrow('not contacting api.openai.com');
            await new CloudProvider('claude', 'k', { baseUrl: 'https://llm-gateway.internal/anthropic' }).setup();
            await new CloudProvider('custom', 'k', { modelName: 'm', baseUrl: 'https://llm-gateway.internal/v1' }).setup();
            expect(() => new CloudProvider('ollama', 'k')).toThrow('--model-name');
            await new CloudProvider('ollama', 'k', { modelName: 'team-model' }).setup();
            expect(() => new CloudProvider('lmstudio', 'k')).toThrow('--model-name');
            await new CloudProvider('lmstudio', 'k', { modelName: 'team-model' }).setup();
            // A provider's own API given as the base URL is still that provider, not a gateway.
            await expect(new CloudProvider('claude', 'k', { baseUrl: 'https://api.anthropic.com' }).setup()).rejects.toThrow('not contacting api.anthropic.com');
            await expect(new CloudProvider('custom', 'k', { modelName: 'm', baseUrl: 'https://api.groq.com/openai/v1' }).setup()).rejects.toThrow('not contacting api.groq.com');
            await new CloudProvider('custom', 'k', { modelName: 'm', baseUrl: 'http://127.0.0.1:8000/v1' }).setup();
        } finally {
            vi.unstubAllEnvs();
        }
    });
});

describe('CloudProvider.chat', () => {
    const history = [
        { role: 'user' as const, content: 'review' },
        { role: 'assistant' as const, content: '', toolCalls: [{ id: 'a', name: 'read_file', arguments: { path: 'x.ts' } }, { id: 'b', name: 'grep', arguments: { pattern: 'y' } }] },
        { role: 'tool' as const, toolCallId: 'a', content: 'x' },
        { role: 'tool' as const, toolCallId: 'b', content: 'y' },
    ];
    const tools = [{ name: 'read_file', description: 'd', parameters: { type: 'object' } }];

    it('speaks Anthropic tool use: grouped tool results, tool_use blocks back', async () => {
        anthropicCreate.mockResolvedValue({ content: [{ type: 'text', text: 'checking' }, { type: 'tool_use', id: 'c', name: 'read_file', input: { path: 'z.ts' } }] });
        const provider = new CloudProvider('claude', 'k', { modelName: 'claude-sonnet-5-5' });
        await provider.setup();
        const reply = await provider.chat(history, tools);
        const sent = anthropicCreate.mock.calls[0][0];
        expect(sent.messages).toHaveLength(3);
        expect(sent.messages[2].content.map((b: any) => b.tool_use_id)).toEqual(['a', 'b']);
        expect(sent.tools[0]).toEqual({ name: 'read_file', description: 'd', input_schema: { type: 'object' } });
        expect(reply).toEqual({ text: 'checking', toolCalls: [{ id: 'c', name: 'read_file', arguments: { path: 'z.ts' } }] });
        expect(sent).not.toHaveProperty('tool_choice');
    });

    it('keeps tools defined but forbids calls when asked for a final answer', async () => {
        anthropicCreate.mockResolvedValue({ content: [{ type: 'text', text: '{}' }] });
        openaiCreate.mockResolvedValue({ choices: [{ message: { content: '{}' } }] });
        for (const name of ['claude', 'openai']) {
            const provider = new CloudProvider(name, 'k', { modelName: 'm' });
            await provider.setup();
            await provider.chat(history, tools, { toolChoice: 'none' });
        }
        expect(anthropicCreate.mock.calls[0][0]).toMatchObject({ tools: [expect.anything()], tool_choice: { type: 'none' } });
        expect(openaiCreate.mock.calls[0][0]).toMatchObject({ tools: [expect.anything()], tool_choice: 'none' });
    });

    it('speaks OpenAI function calling, and survives malformed arguments', async () => {
        openaiCreate.mockResolvedValue({ choices: [{ message: { content: null, tool_calls: [{ id: 'c', function: { name: 'grep', arguments: '{not json' } }] } }] });
        const provider = new CloudProvider('openai', 'k', { modelName: 'm' });
        await provider.setup();
        const reply = await provider.chat(history, tools);
        const sent = openaiCreate.mock.calls[0][0];
        expect(sent.messages[1].tool_calls[0].function).toEqual({ name: 'read_file', arguments: '{"path":"x.ts"}' });
        expect(sent.messages[2]).toEqual({ role: 'tool', tool_call_id: 'a', content: 'x' });
        expect(sent.tools[0].type).toBe('function');
        expect(reply).toEqual({ text: '', toolCalls: [{ id: 'c', name: 'grep', arguments: {} }] });
    });
});

describe('prompt caching', () => {
    it('caches the first prompt for Claude, directly and through OpenRouter, and nowhere else', async () => {
        anthropicCreate.mockResolvedValue({ content: [{ type: 'text', text: '{}' }] });
        openaiCreate.mockResolvedValue({ choices: [{ message: { content: '{}' } }] });
        const first = [{ role: 'user' as const, content: 'big diff' }];
        const claude = new CloudProvider('claude', 'k', { modelName: 'claude-sonnet-5-5' });
        const viaOpenRouter = new CloudProvider('openrouter', 'k', { baseUrl: 'https://openrouter.ai/api/v1', modelName: 'anthropic/claude-sonnet-5.5' });
        const other = new CloudProvider('openrouter', 'k', { baseUrl: 'https://openrouter.ai/api/v1', modelName: 'openai/gpt-5' });
        for (const p of [claude, viaOpenRouter, other]) { await p.setup(); await p.chat(first, []); }
        const cached = { role: 'user', content: [{ type: 'text', text: 'big diff', cache_control: { type: 'ephemeral' } }] };
        expect(anthropicCreate.mock.calls[0][0].messages[0]).toEqual(cached);
        expect(openaiCreate.mock.calls[0][0].messages[0]).toEqual(cached);
        expect(openaiCreate.mock.calls[1][0].messages[0]).toEqual({ role: 'user', content: 'big diff' });
    });
});

describe('priceTokens', () => {
    it('prices known models and refuses to guess for the rest', () => {
        expect(priceTokens('anthropic/claude-opus-5.5', 1_000_000, 1_000_000)).toBe(24);
        expect(priceTokens('mystery-7b', 1, 1)).toBeUndefined();
    });
});

describe('sampling parameters for Claude', () => {
    it('sends no temperature to the Claude models that reject it, and keeps it for those that take it and for other providers', async () => {
        anthropicCreate.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } });
        openaiCreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
        const sent = async (provider: string, modelName: string, call: 'analyze' | 'chat') => {
            const p = new CloudProvider(provider, 'k', { modelName });
            await p.setup();
            if (call === 'analyze') await p.analyze('p', { temperature: 0.2 });
            else await p.chat([{ role: 'user', content: 'p' }], [], { temperature: 0.2 });
            const create = provider === 'claude' ? anthropicCreate : openaiCreate;
            return create.mock.calls[create.mock.calls.length - 1][0];
        };
        for (const model of ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-sonnet-5', 'claude-haiku-5-5', 'claude-fable-5-1']) {
            expect(await sent('claude', model, 'analyze')).not.toHaveProperty('temperature');
            expect(await sent('claude', model, 'chat')).not.toHaveProperty('temperature');
        }
        for (const model of ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5']) {
            expect(await sent('claude', model, 'analyze')).toMatchObject({ temperature: 0.2 });
            expect(await sent('claude', model, 'chat')).toMatchObject({ temperature: 0.2 });
        }
        expect(await sent('openrouter', 'anthropic/claude-sonnet-5.5', 'analyze')).toMatchObject({ temperature: 0.2 }); // OpenRouter's path is unchanged
        // A temperature of 0 is a temperature: kept on a model that takes one, on both calls.
        for (const call of ['analyze', 'chat'] as const) {
            const p = new CloudProvider('claude', 'k', { modelName: 'claude-sonnet-4-6' });
            await p.setup();
            if (call === 'analyze') await p.analyze('p', { temperature: 0 });
            else await p.chat([{ role: 'user', content: 'p' }], [], { temperature: 0 });
            expect(anthropicCreate.mock.calls[anthropicCreate.mock.calls.length - 1][0]).toMatchObject({ temperature: 0 });
        }
    });
});

