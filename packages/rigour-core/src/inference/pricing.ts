/**
 * List prices for pricing a run's tokens when the provider does not report cost itself (OpenRouter does; see
 * cloud-provider.ts), or reports a figure Rigour cannot trust (Claude Code behind a gateway: reviewer/claude-cost.ts).
 * USD per million tokens.
 *
 * Only models whose price we have checked are listed. An unlisted model gets
 * no cost at all rather than a guess: a wrong number in Studio is worse than
 * a missing one.
 */
interface Rates {
    input: number;
    output: number;
    cacheRead: number;
}

/** A model's rates, and the higher ones it is billed at when a request's prompt is longer than `above` tokens. */
interface Price extends Rates {
    long?: Rates & { above: number };
}

/** Cache writes, as multiples of the input rate: a five-minute entry, and a one-hour one. */
const CACHE_WRITE = 1.25;
const CACHE_WRITE_1H = 2;

const PRICES: Array<[RegExp, Price]> = [
    [/claude-opus-5[.-]5/, { input: 4, output: 20, cacheRead: 0.2 }],
    [/claude-sonnet-5[.-]5/, { input: 2, output: 10, cacheRead: 0.1 }],
    [/claude-haiku-5[.-]5/, { input: 0.1, output: 0.5, cacheRead: 0.01, long: { above: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05 } }],
    [/claude-haiku-4[.-]5/, { input: 1, output: 5, cacheRead: 0.1 }],
    // OpenAI, for the codex judge (Codex reports tokens only): the Standard rates for prompts up to 272K tokens, read
    // 2026-12-10 from developers.openai.com/api/docs/pricing. Exact ids: a variant not listed here (a -codex-mini) has no price.
    [/^gpt-5\.6-sol$/, { input: 5, output: 30, cacheRead: 0.5 }],
    [/^gpt-5\.6-terra$/, { input: 2, output: 12, cacheRead: 0.2 }],
    [/^gpt-5\.6-luna$/, { input: 0.2, output: 1.2, cacheRead: 0.02 }],
    [/^gpt-5\.5$/, { input: 5, output: 30, cacheRead: 0.5 }],
    [/^gpt-5\.4$/, { input: 2.5, output: 15, cacheRead: 0.25 }],
    [/^gpt-5\.4-mini$/, { input: 0.75, output: 4.5, cacheRead: 0.075 }],
    [/^gpt-5\.4-nano$/, { input: 0.2, output: 1.25, cacheRead: 0.02 }],
    [/^gpt-5\.3-codex$/, { input: 1.75, output: 14, cacheRead: 0.175 }],
    [/^gpt-5\.2$/, { input: 1.75, output: 14, cacheRead: 0.175 }],
    [/^gpt-5(\.1)?$/, { input: 1.25, output: 10, cacheRead: 0.125 }],
    [/^gpt-5-mini$/, { input: 0.25, output: 2, cacheRead: 0.025 }],
    [/^gpt-5-nano$/, { input: 0.05, output: 0.4, cacheRead: 0.005 }],
];

/** A model id without a gateway's prefix: `anthropic/claude-haiku-5.5` and `openrouter/anthropic/claude-haiku-5.5` are `claude-haiku-5.5`. */
function modelKey(model: string): string {
    return model.trim().toLowerCase().split('/').pop() ?? '';
}

export function listPrice(model: string): Price | undefined {
    const name = modelKey(model);
    return PRICES.find(([pattern]) => pattern.test(name))?.[1];
}

/** A run's tokens: `fresh` is the input read neither from nor into the cache. */
export interface RunTokens { fresh: number; cacheRead: number; cacheWrite: number; output: number }

/**
 * What a run's tokens cost at list price, or undefined for a model whose price we have not checked. `largestPrompt` is
 * the longest prompt any one of its requests sent; unknown, a model with a long-prompt rate is priced at it, so the
 * figure is never lower than the bill. `hourCache`: its cache entries were written for an hour, at the higher rate.
 */
export function priceRun(model: string, tokens: RunTokens, largestPrompt?: number, hourCache = false): number | undefined {
    const price = listPrice(model);
    if (!price) return undefined;
    const rates = price.long && (largestPrompt === undefined || largestPrompt > price.long.above) ? price.long : price;
    const write = rates.input * (hourCache ? CACHE_WRITE_1H : CACHE_WRITE);
    return (tokens.fresh * rates.input + tokens.cacheRead * rates.cacheRead + tokens.cacheWrite * write + tokens.output * rates.output) / 1_000_000;
}

export function priceTokens(model: string, inputTokens: number, outputTokens: number): number | undefined {
    return priceRun(model, { fresh: inputTokens, cacheRead: 0, cacheWrite: 0, output: outputTokens });
}
