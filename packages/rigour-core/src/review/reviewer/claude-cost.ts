/**
 * What a Claude Code run cost. Claude Code prices a model id it does not know (a gateway's, such as OpenRouter's
 * `anthropic/claude-haiku-5.5`) at its default model's rates, so its `total_cost_usd` can be many times the bill. Rigour
 * prices the run's tokens itself where it knows the model's price, and keeps Claude Code's figure where it does not:
 * a cap is checked against a number that may be too high, never against none.
 */
import { priceRun, type RunTokens } from '../../inference/pricing.js';

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

interface ModelSpend { model: string; tokens: RunTokens; reported?: number; managed?: boolean }

/** The run's cost from its stream's events and final `result` event, or undefined when neither Rigour nor Claude Code can price it. */
export function claudeRunCost(events: any[], result: any): number | undefined {
    const reported = typeof result?.total_cost_usd === 'number' ? result.total_cost_usd : undefined;
    const spends = byModel(events, result);
    if (spends.length === 0) return reported;
    const largestPrompt = largestPromptOf(events);
    const hourCache = n(result?.usage?.cache_creation?.ephemeral_1h_input_tokens) > 0;
    let total = 0;
    for (const spend of spends) {
        // A managed-settings price is the organisation's own rate for the model: Claude Code's figure is the one to keep.
        const priced = spend.managed ? undefined : priceRun(spend.model, spend.tokens, largestPrompt, hourCache);
        const cost = priced ?? spend.reported;
        if (cost === undefined) return reported;
        total += cost;
    }
    return total;
}

/** Tokens per model: from `modelUsage` when Claude Code reports it, else the run's usage under the model it started with. */
function byModel(events: any[], result: any): ModelSpend[] {
    const usage = result?.modelUsage;
    if (usage && typeof usage === 'object' && Object.keys(usage).length) {
        return Object.entries<any>(usage).map(([model, u]) => ({
            model,
            tokens: { fresh: n(u?.inputTokens), cacheRead: n(u?.cacheReadInputTokens), cacheWrite: n(u?.cacheCreationInputTokens), output: n(u?.outputTokens) },
            ...(typeof u?.costUSD === 'number' ? { reported: u.costUSD } : {}),
            ...(u?.costBasis === 'managed' ? { managed: true } : {}),
        }));
    }
    const model = events.find(e => e?.type === 'system' && e.subtype === 'init')?.model;
    const u = result?.usage;
    if (typeof model !== 'string' || !u) return [];
    return [{ model, tokens: { fresh: n(u.input_tokens), cacheRead: n(u.cache_read_input_tokens), cacheWrite: n(u.cache_creation_input_tokens), output: n(u.output_tokens) } }];
}

/** The longest prompt one model call sent (its input, cached or not), or undefined when the stream shows no call. */
function largestPromptOf(events: any[]): number | undefined {
    const prompts = events.filter(e => e?.type === 'assistant' && e.message?.usage).map(e => {
        const u = e.message.usage;
        return n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens);
    });
    return prompts.length ? Math.max(...prompts) : undefined;
}
