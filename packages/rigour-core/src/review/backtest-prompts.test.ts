import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ConfigSchema } from '../types/index.js';
import { comparePrompts, formatPrompts } from './backtest-prompts.js';
import { installFakeJudges } from './reviewer/__tests__/judge-fakes.js';
import type { BacktestItem, BacktestOptions, Ledger } from './backtest.js';

let repo: string;
let commit: string;
beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'backtest-prompts-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@x', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1;\n');
    git('add', '-A');
    git('commit', '-qm', 'one');
    git('checkout', '-qb', 'change');
    fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 2;\n');
    git('commit', '-qam', 'two');
    commit = git('rev-parse', 'HEAD');
});
afterEach(() => { fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

const POINTS = 6;
const ledger = (rounds: number, last: object = {}): Ledger => ({ rounds: Array.from({ length: rounds }, (_, r) => ({ id: `r${r + 1}`, commit, base: 'main', must_not_flag: [], points: Array.from({ length: POINTS }, (_, p) => ({ id: `P${p + 1}`, point: 'p', file: 'a.ts', text: `point ${p + 1}$` })), ...(r === rounds - 1 ? last : {}) })) });
const found = (text: string, over: Partial<BacktestItem> = {}): BacktestItem => ({ gate: 'reviewer:claude', file: 'a.ts', line: 1, text, blocking: false, shown: true, ...over });
const compare = (rounds: Ledger, collect: NonNullable<BacktestOptions['collect']>) => comparePrompts(repo, ConfigSchema.parse({ version: 1 }), rounds, { collect });
const first = (n: number) => Array.from({ length: n }, (_, p) => found(`point ${p + 1}`));

it('counts the points each prompt raised itself, at any severity, and says what else it raised and blocked', async () => {
    const order: string[] = [];
    const report = await compare(ledger(2), async (_tree, round, _config, prompt) => {
        order.push(`${round.id} ${prompt}`);
        return prompt === 'short'
            ? { items: [...first(6), found('something else'), found('point 1', { gate: 'unused-export', shown: undefined, blocking: true })], costUsd: 0.5 }
            : { items: [found('point 1', { blocking: true }), found('point 2', { shown: undefined })], costUsd: 1 }; // the second is a note: its quote was not checked
    });
    expect(order).toEqual(['r1 steps', 'r1 short', 'r2 short', 'r2 steps']);
    expect(report.scores).toMatchObject([{ prompt: 'steps', raised: ['r1 P1', 'r2 P1'], others: 0, costUsd: 2 }, { prompt: 'short', others: 2, costUsd: 1 }]);
    expect(report.scores[1].raised).toHaveLength(12);
    expect(report.better).toBe('short');
    const text = formatPrompts(report);
    expect(text).toContain('Two prompts on the same 2 round(s), 12 point(s) people made');
    expect(text).toContain('the short prompt: raised 12/12, 2 other point(s), 0 block(s) on code people approved, $1.00');
    expect(text).toContain('only the short prompt raised: r1 P2, r1 P3');
    expect(text).toContain('Set review.reviewer.prompt: short.');
});

it('names no winner on a gap that chance explains, nor on none', async () => {
    const small = await compare(ledger(1), async (_tree, _round, _config, prompt) => ({ items: first(prompt === 'short' ? 5 : 3) }));
    expect(small.better).toBeUndefined();
    expect(formatPrompts(small)).toContain('Neither is clearly better');
    expect((await compare(ledger(1), async () => ({ items: first(4) }))).better).toBeUndefined();
});

it('counts blocks on code a person approved, and leaves out a round one prompt gave no verdict on', async () => {
    const ran: string[] = [];
    const approved = await compare(ledger(2, { approved: true, points: [] }), async (_tree, round, _config, prompt) => {
        ran.push(`${round.id} ${prompt}`);
        return round.id === 'r1' && prompt === 'steps' ? { items: [], reviewerError: 'the plan is used up' } : { items: [found('no', { blocking: true })] };
    });
    expect(ran).toEqual(['r1 steps', 'r2 short', 'r2 steps']);
    expect(approved).toMatchObject({ rounds: 1, points: 0, scores: [{ falseBlocks: 1 }, { falseBlocks: 1 }], left_out: [{ round: 'r1', why: 'the numbered steps: the plan is used up' }] });
    expect(formatPrompts(approved)).toContain('No point to compare on');
});

it('finds no winner in one point of a thousand', async () => {
    const many: Ledger = { rounds: [{ id: 'r1', commit, base: 'main', must_not_flag: [], points: Array.from({ length: 1101 }, (_, p) => ({ id: `P${p}`, point: 'p', file: 'a.ts', lines: [p + 1, p + 1] })) }] };
    const report = await compare(many, async (_tree, _round, _config, prompt) => ({ items: Array.from({ length: 1101 }, (_, p) => p).filter(p => (p < 551) === (prompt === 'steps')).map(p => found('x', { line: p + 1 })) }));
    expect(report.scores.map(s => s.raised.length)).toEqual([551, 550]);
    expect(report.better).toBeUndefined();
});

it('gives the judges each prompt whole, never divided by the orchestrator, and leaves out a round where it must be', async () => {
    const judges = installFakeJudges();
    try {
        const config = (orchestrator: string) => ConfigSchema.parse({ version: 1, review: { reviewer: { enabled: true, reviewers: ['claude'], orchestrator } } });
        const real = (orchestrator: string) => comparePrompts(repo, config(orchestrator), ledger(1), { configNow: true });
        expect((await real('on')).rounds).toBe(1);
        const [steps, short] = judges.runs().map(run => run.prompt);
        expect(steps).toContain('1. Prior points.');
        expect(steps).not.toContain('Do step(s)');
        expect(short).toContain('working in whatever order you find best');
        expect((await real('required')).left_out).toEqual([{ round: 'r1', why: 'the short prompt: the team requires the orchestrator, which always uses the numbered steps' }]);
    } finally {
        judges.remove();
    }
}, 60_000);
