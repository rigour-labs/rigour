import { describe, expect, it } from 'vitest';
import { pricedAnswer, unpricedCaveat } from './judge-cost.js';

describe("a judge run's cost, for the caps", () => {
    it("prices a codex run's tokens at its model's list price, its cached input at the cached rate", () => {
        // Codex and Cursor reviews added nothing to the dollar caps: Codex reports tokens only.
        const answer = { text: 'x', tokens: { input: 1_000_000, cacheRead: 400_000, output: 100_000 } };
        expect(pricedAnswer(answer, 'gpt-5.4').costUsd).toBeCloseTo(0.6 * 2.5 + 0.4 * 0.25 + 0.1 * 15);
        expect(pricedAnswer(answer, 'openai/gpt-5.4').costUsd).toBeCloseTo(3.1); // a gateway's prefix
    });

    it('keeps a reported cost, and prices nothing it cannot: no tokens, no model, or a model with no checked price', () => {
        expect(pricedAnswer({ text: 'x', costUsd: 0.2, tokens: { input: 10, output: 1 } }, 'gpt-5.4').costUsd).toBe(0.2);
        expect(pricedAnswer({ text: 'x' }, 'gpt-5.4').costUsd).toBeUndefined();
        expect(pricedAnswer({ text: 'x', tokens: { input: 10, output: 1 } }, undefined).costUsd).toBeUndefined();
        expect(pricedAnswer({ text: 'x', tokens: { input: 10, output: 1 } }, 'gpt-5-codex-mini').costUsd).toBeUndefined();
    });

    it('says which judges no dollar cap could count, and why', () => {
        expect(unpricedCaveat(new Map())).toBeUndefined();
        expect(unpricedCaveat(new Map([['cursor', undefined], ['codex', undefined]]))).toBe('cost not counted toward max_usd_per_review or max_usd_per_day: cursor reports no usage; codex reports tokens only, and the model it ran is not known (set review.reviewer.models.codex)');
        expect(unpricedCaveat(new Map([['codex', 'gpt-5-codex-mini']]))).toContain('gpt-5-codex-mini has no price Rigour has checked');
    });
});
