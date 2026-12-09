import { describe, expect, it } from 'vitest';
import { ADAPTERS } from './adapters.js';
import { overBudget } from './caps.js';
import { claudeRunCost } from './claude-cost.js';

/** One review's tokens, as a Claude Code run through a gateway reports them: mostly cache reads, prompts under 100K. */
const USAGE = { input_tokens: 2_000, cache_read_input_tokens: 400_000, cache_creation_input_tokens: 60_000, output_tokens: 8_000 };
/** Those tokens at Claude Haiku 5.5's rates: $0.10 fresh, $0.01 cache read, $0.125 cache write, $0.50 output per million. */
const HAIKU_COST = (2_000 * 0.1 + 400_000 * 0.01 + 60_000 * 0.125 + 8_000 * 0.5) / 1_000_000;

/** A stream-json run: the init event names the model, one call's usage, then the result with Claude Code's own figure. */
function stream(model: string, result: Record<string, unknown>, prompt = 40_000): any[] {
    return [
        { type: 'system', subtype: 'init', model },
        { type: 'assistant', message: { id: 'm1', usage: { input_tokens: 10, cache_read_input_tokens: prompt - 10, cache_creation_input_tokens: 0, output_tokens: 5 }, content: [] } },
        { type: 'result', result: '{}', usage: USAGE, ...result },
    ];
}
const cost = (events: any[]) => claudeRunCost(events, events.at(-1));

describe("pricing a Claude Code run Rigour's way", () => {
    it('prices a gateway model id at its own rates, not the inflated figure Claude Code guessed, so the review stays under its cap', () => {
        const events = stream('anthropic/claude-haiku-5.5', { total_cost_usd: 3.26 });
        expect(cost(events)).toBeCloseTo(HAIKU_COST, 10);
        expect(overBudget({ runs: 0, usd: 0 }, { max_usd_per_review: 2 }, 1, cost(events))).toBeUndefined();
        expect(overBudget({ runs: 0, usd: 0 }, { max_usd_per_review: 2 }, 1, 3.26)).toContain('max_usd_per_review'); // what 7.3.0 did
        const answer = ADAPTERS.claude.answer(events.map(e => JSON.stringify(e)).join('\n'));
        expect(answer.costUsd).toBeCloseTo(HAIKU_COST, 10);
    });

    it("prices each model in Claude Code's modelUsage, gateway prefixes and all", () => {
        const modelUsage = {
            'openrouter/anthropic/claude-haiku-5.5': { inputTokens: 2_000, cacheReadInputTokens: 400_000, cacheCreationInputTokens: 60_000, outputTokens: 8_000, costUSD: 3.26, costBasis: 'unknown' },
        };
        expect(cost(stream('openrouter/anthropic/claude-haiku-5.5', { total_cost_usd: 3.26, modelUsage }))).toBeCloseTo(HAIKU_COST, 10);
    });

    it("keeps Claude Code's figure for a model Rigour has no price for, never no cost at all", () => {
        expect(cost(stream('qwen/qwen3-coder', { total_cost_usd: 3.26 }))).toBe(3.26);
        expect(claudeRunCost([], { total_cost_usd: 0.42, usage: USAGE })).toBe(0.42); // no init event: the model is unknown
        expect(cost(stream('qwen/qwen3-coder', {}))).toBeUndefined(); // nothing to go on from either
        // One model priced by Rigour, one only by Claude Code: each its own, summed.
        const modelUsage = {
            'claude-haiku-5-5': { inputTokens: 1_000_000, outputTokens: 0, costUSD: 9 },
            'mystery-7b': { inputTokens: 10, outputTokens: 10, costUSD: 0.5 },
        };
        expect(cost(stream('claude-haiku-5-5', { total_cost_usd: 9.5, modelUsage }))).toBeCloseTo(0.1 + 0.5, 10);
        // An unknown model Claude Code gave no per-model figure for: the run's whole figure.
        expect(cost(stream('claude-haiku-5-5', { total_cost_usd: 9.5, modelUsage: { ...modelUsage, 'mystery-7b': { inputTokens: 10 } } }))).toBe(9.5);
    });

    it("keeps an organisation's own managed-settings price", () => {
        const modelUsage = { 'claude-haiku-5-5': { inputTokens: 1_000_000, outputTokens: 0, costUSD: 0.07, costBasis: 'managed' } };
        expect(cost(stream('claude-haiku-5-5', { total_cost_usd: 0.07, modelUsage }))).toBe(0.07);
    });

    it('prices cache reads and writes at their own rates, an hour-long entry at the higher one', () => {
        const only = (usage: Record<string, number>, extra: Record<string, unknown> = {}) => claudeRunCost([{ type: 'system', subtype: 'init', model: 'claude-opus-5-5' }], { total_cost_usd: 99, usage: { input_tokens: 0, output_tokens: 0, ...usage }, ...extra });
        expect(only({ cache_read_input_tokens: 1_000_000 })).toBeCloseTo(0.2, 10);
        expect(only({ cache_creation_input_tokens: 1_000_000 })).toBeCloseTo(5, 10);
        expect(only({ cache_creation_input_tokens: 1_000_000 }, { usage: { cache_creation_input_tokens: 1_000_000, cache_creation: { ephemeral_1h_input_tokens: 1_000_000 } } })).toBeCloseTo(8, 10);
    });

    it("prices Haiku 5.5 at its long-prompt rates when any call's prompt passed 100K, or when no call shows its prompt", () => {
        const long = (2_000 * 0.5 + 400_000 * 0.05 + 60_000 * 0.625 + 8_000 * 2.5) / 1_000_000;
        expect(cost(stream('claude-haiku-5-5', { total_cost_usd: 3.26 }, 150_000))).toBeCloseTo(long, 10);
        expect(claudeRunCost([{ type: 'system', subtype: 'init', model: 'claude-haiku-5-5' }], { total_cost_usd: 3.26, usage: USAGE })).toBeCloseTo(long, 10);
    });
});
