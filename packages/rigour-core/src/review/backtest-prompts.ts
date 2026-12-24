/**
 * `rigour backtest --compare-prompts`: the numbered steps against the short prompt (review.reviewer.prompt), on the same
 * rounds, with the same judges, every point reported. What counts is a person's point the reviewer raised itself, at any
 * severity, with a quote that is in the code: whoever runs the review decides what blocks. How many other points each
 * prompt raised, what it would block on code a person approved, the cost and the time are said beside it, because
 * raising everything would win the first number alone.
 */
import type { Config } from '../types/index.js';
import { LEDGER_PATH, matches, runBacktest, type BacktestOptions, type Ledger, type LedgerRound, type RoundResult } from './backtest.js';

const PROMPTS = ['steps', 'short'] as const;
type Prompt = typeof PROMPTS[number];

interface PromptScore {
    prompt: Prompt;
    /** `<round> <point id>` of every person's point it raised. */
    raised: string[];
    /** Its points that match nothing a person wrote down: real or not, nobody has said. */
    others: number;
    /** What it would block on code a person approved. */
    falseBlocks: number;
    costUsd?: number;
    seconds: number;
}
export interface PromptComparison {
    rounds: number;
    points: number;
    scores: PromptScore[];
    /** Rounds left out, with why: a round counts only when both prompts gave a verdict on it. */
    left_out: Array<{ round: string; why: string }>;
    /** The prompt that raised more, when chance alone would rarely give a lead like it. */
    better?: Prompt;
}

/** Runs every round with each prompt, one round at a time, so a run that stops early still has whole pairs. */
export async function comparePrompts(cwd: string, config: Config, ledger: Ledger, options: BacktestOptions = {}): Promise<PromptComparison> {
    const rounds = options.round ? ledger.rounds.filter(r => r.id === options.round) : ledger.rounds;
    if (!rounds.length) throw new Error(`no round "${options.round}" in ${LEDGER_PATH}: ${ledger.rounds.map(r => r.id).join(', ')}`);
    const pairs: Array<{ round: LedgerRound; results: Record<Prompt, RoundResult> }> = [];
    const left_out: PromptComparison['left_out'] = [];
    for (const [i, round] of rounds.entries()) {
        const results: Partial<Record<Prompt, RoundResult>> = {};
        let failed: string | undefined;
        // Each goes first on every other round, so what a first run leaves behind (a warm cache) favours neither.
        for (const prompt of i % 2 ? [...PROMPTS].reverse() : PROMPTS) {
            options.progress?.(`backtest ${round.id}: ${WHAT[prompt]}`);
            const [result] = await runBacktest(cwd, config, { rounds: [round] }, { ...options, round: undefined, reviewer: true, prompt });
            results[prompt] = result;
            failed = result.reviewerError && `${WHAT[prompt]}: ${result.reviewerError}`;
            if (failed) break; // half a pair says nothing, and the other half would still cost
        }
        if (failed) left_out.push({ round: round.id, why: failed });
        else pairs.push({ round, results: results as Record<Prompt, RoundResult> });
    }
    const scores = PROMPTS.map(prompt => scoreOf(prompt, pairs.map(({ round, results }) => ({ round, result: results[prompt] }))));
    const [steps, short] = scores.map((score, i) => score.raised.filter(id => !scores[1 - i].raised.includes(id)).length);
    const better = steps === short || chanceOf(steps, short) > 0.1 ? undefined : steps > short ? 'steps' : 'short';
    return { rounds: pairs.length, points: pairs.reduce((sum, { round }) => sum + round.points.length, 0), scores, left_out, ...(better ? { better } : {}) };
}

function scoreOf(prompt: Prompt, rounds: Array<{ round: LedgerRound; result: RoundResult }>): PromptScore {
    const costs = rounds.map(({ result }) => result.costUsd).filter((usd): usd is number => usd !== undefined);
    const own = rounds.map(({ round, result }) => ({ round, items: result.items.filter(item => item.shown) }));
    return {
        prompt,
        raised: own.flatMap(({ round, items }) => round.points.filter(point => items.some(item => matches(point, item))).map(point => `${round.id} ${point.id}`)),
        others: own.reduce((sum, { round, items }) => sum + items.filter(item => !round.points.some(point => matches(point, item))).length, 0),
        falseBlocks: own.reduce((sum, { round, items }) => sum + items.filter(item => item.blocking && (round.approved || round.must_not_flag.some(good => matches(good, item)))).length, 0),
        ...(costs.length ? { costUsd: costs.reduce((a, b) => a + b, 0) } : {}),
        seconds: Math.round(rounds.reduce((sum, { result }) => sum + result.durationMs, 0) / 1000),
    };
}

/** How often two equal prompts would split the points only one of them raised at least this unevenly (a two-sided sign test). */
function chanceOf(a: number, b: number): number {
    const n = a + b;
    // Each split's probability in logarithms: 2^n and the ways to split both pass what a number holds near a thousand points.
    let log = (1 - n) * Math.LN2;
    let tail = 0;
    for (let k = 0; k <= Math.min(a, b); k++) {
        tail += Math.exp(log);
        log += Math.log((n - k) / (k + 1));
    }
    return Math.min(1, tail);
}

const WHAT: Record<Prompt, string> = { steps: 'the numbered steps', short: 'the short prompt' };

export function formatPrompts({ rounds, points, scores, left_out, better }: PromptComparison): string {
    const lines = [`Two prompts on the same ${rounds} round(s), ${points} point(s) people made`];
    for (const s of scores) lines.push(`  ${WHAT[s.prompt]}: raised ${s.raised.length}/${points}, ${s.others} other point(s), ${s.falseBlocks} block(s) on code people approved${s.costUsd !== undefined ? `, $${s.costUsd.toFixed(2)}` : ''}${rounds ? `, ${Math.round(s.seconds / rounds)}s a round` : ''}`);
    for (const [i, s] of scores.entries()) {
        const only = s.raised.filter(id => !scores[1 - i].raised.includes(id));
        if (only.length) lines.push(`  only ${WHAT[s.prompt]} raised: ${only.join(', ')}`);
    }
    for (const { round, why } of left_out) lines.push(`  left out: ${round}, no verdict with ${why}`);
    if (!points) lines.push('No point to compare on: add rounds with points to the ledger.');
    else if (better) lines.push(`Better here: ${WHAT[better]}. Set review.reviewer.prompt: ${better}${better === 'steps' ? ' (the default)' : ''}.`);
    else lines.push('Neither is clearly better: a gap this size can be chance. Keep the prompt you have, or add rounds and run it again.');
    return lines.join('\n');
}
