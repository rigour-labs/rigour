/**
 * What a judge run cost, for the caps (review.reviewer.max_usd_per_review, max_usd_per_day). Claude Code and an API
 * gateway report dollars; Codex reports only tokens, priced here at the list price of the model it ran, when Rigour
 * knows that model and its price (inference/pricing.ts). A run that stays unpriced (Cursor reports no usage at all, or
 * a Codex model with no checked price) is said on the review's record: the dollar caps cannot count it.
 */
import { priceRun } from '../../inference/pricing.js';
import type { ReviewerName, Spend } from './adapters.js';

/** The answer with its cost: as reported, else its tokens at `model`'s list price (Codex, an API that reports none), else none. */
export function pricedAnswer<T extends { text: string } & Spend>(answer: T, model: string | undefined): T & Spend {
    if (answer.costUsd !== undefined || !answer.tokens || !model) return answer;
    const cacheRead = answer.tokens.cacheRead ?? 0;
    const cost = priceRun(model, { fresh: Math.max(0, answer.tokens.input - cacheRead), cacheRead, cacheWrite: 0, output: answer.tokens.output });
    return cost === undefined ? answer : { ...answer, costUsd: cost };
}

/** The record's line for judges whose runs no dollar cap could count, or undefined when every run was priced. */
export function unpricedCaveat(unpriced: Map<ReviewerName, string | undefined>): string | undefined {
    if (unpriced.size === 0) return undefined;
    const why = [...unpriced].map(([name, model]) => name === 'cursor'
        ? 'cursor reports no usage'
        : name === 'codex' ? `codex reports tokens only, and ${model ? `${model} has no price Rigour has checked` : 'the model it ran is not known (set review.reviewer.models.codex)'}`
            : `${name} reported no cost${model ? `, and ${model} has no price Rigour has checked` : ''}`);
    return `cost not counted toward max_usd_per_review or max_usd_per_day: ${why.join('; ')}`;
}
