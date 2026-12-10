import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { capOrigin, overBudget, reviewBudget } from './caps.js';
import { ADAPTERS } from './adapters.js';

describe("a review's cost cap, held inside each run", () => {
    it('gives each run what is left of the cap, shared by the runs started together, and nothing without a cap', () => {
        // One review cost $0.39 against a $0.15 cap: the cap was checked only between runs, never inside one.
        expect(reviewBudget(0.15, 0)).toBe(0.15);
        expect(reviewBudget(0.15, 0.05, 2)).toBeCloseTo(0.05);
        expect(reviewBudget(0.15, 0.4)).toBe(0);
        expect(reviewBudget(undefined, 1)).toBeUndefined();
    });

    it("tells a claude judge its budget with --max-budget-usd (verified on 2.1.332: it stops after the turn that reaches it), never an older or unknown one", () => {
        const args = ADAPTERS.claude.args('p', undefined, { version: '2.1.332 (Claude Code)', budgetUsd: 0.15 });
        expect(args.slice(args.indexOf('--max-budget-usd'), args.indexOf('--max-budget-usd') + 2)).toEqual(['--max-budget-usd', '0.15']);
        expect(ADAPTERS.claude.args('p', undefined, { version: '2.1.332', budgetUsd: 0 })).toContain('0.01'); // spent already: stops after one turn
        expect(ADAPTERS.claude.args('p', undefined, { version: '2.1.332' })).not.toContain('--max-budget-usd');
        expect(ADAPTERS.claude.args('p', undefined, { version: '2.1.200', budgetUsd: 0.15 })).not.toContain('--max-budget-usd');
        expect(ADAPTERS.claude.args('p', undefined, { version: '2.1.332', budgetUsd: 0.15, runCode: true })).toContain('--max-budget-usd');
        // Claude Code's own aliases are priced by Claude Code too; a gateway's id is not.
        for (const alias of ['sonnet', 'opus', 'haiku', 'sonnet[1m]', 'claude-sonnet-5-5[1m]']) expect(ADAPTERS.claude.args('p', alias, { version: '2.1.332', budgetUsd: 0.15 }), alias).toContain('--max-budget-usd');
        expect(ADAPTERS.claude.args('p', 'anthropic/claude-haiku-5.5', { version: '2.1.332', budgetUsd: 0.15 })).not.toContain('--max-budget-usd');
    });
});

describe('the spending caps', () => {
    const caps = { max_runs_per_day: 40, max_usd_per_day: 10, max_usd_per_review: 2 };

    it('leaves room while every cap does, and names the one that is reached, with its key', () => {
        expect(overBudget({ runs: 3, usd: 1 }, caps, 1, 0.5)).toBeUndefined();
        expect(overBudget({ runs: 3, usd: 1 }, caps, 1, 2)).toBe("this review's cost cap is reached: $2.00 of $2.00 spent by this review (review.reviewer.max_usd_per_review)");
        // Less than a cent left starts no run: a budget below a cent buys no turn.
        expect(overBudget({ runs: 3, usd: 1 }, caps, 1, 1.995)).toContain("this review's cost cap is reached");
        expect(overBudget({ runs: 3, usd: 1 }, caps, 1, 1.99)).toBeUndefined();
        expect(overBudget({ runs: 40, usd: 1 }, caps, 1)).toContain('(review.reviewer.max_runs_per_day)');
        expect(overBudget({ runs: 3, usd: 10 }, caps, 1)).toContain('(review.reviewer.max_usd_per_day)');
        // A day with less than a cent left starts no run either, as a review's cap does.
        expect(overBudget({ runs: 3, usd: 9.995 }, caps, 1)).toContain("the daily cost cap is reached: $9.99 of $10.00");
        expect(overBudget({ runs: 3, usd: 9.98 }, caps, 1)).toBeUndefined();
    });

    it('checks the review first: one review may not spend the day', () => {
        expect(overBudget({ runs: 40, usd: 10 }, caps, 1, 2)).toContain('max_usd_per_review');
    });
});

let repo: string;
beforeEach(() => { repo = fs.mkdtempSync(path.join(os.tmpdir(), 'caps-')); });
afterEach(() => { fs.rmSync(repo, { recursive: true, force: true }); });
const today = { runs: 3, usd: 10.4 };
const yml = (text: string) => fs.writeFileSync(path.join(repo, 'rigour.yml'), text);

describe('a review skipped by the daily cost cap', () => {
    it("says the cap is Rigour's default when rigour.yml is silent, and how to change it", () => {
        yml('version: 1\nreview:\n  reviewer:\n    enabled: true\n');
        const reason = overBudget(today, capOrigin({ max_usd_per_day: 10, usd_per_day_from: 'team' }, repo), 1);
        expect(reason).toBe("the daily cost cap is reached: $10.40 of $10.00 reported today in this repository (review.reviewer.max_usd_per_day). The cap is $10.00, Rigour's default: rigour.yml does not set review.reviewer.max_usd_per_day. To change it, set review.reviewer.max_usd_per_day in rigour.yml; your own reviewer.max_usd_per_day (~/.rigour/settings.json) can only lower it.");
    });

    it('treats a repository with no rigour.yml as silent', () => {
        expect(overBudget(today, capOrigin({ max_usd_per_day: 10, usd_per_day_from: 'team' }, repo), 1)).toContain("Rigour's default");
    });

    it('says rigour.yml sets it when it does, even at the default value', () => {
        yml('review:\n  reviewer:\n    max_usd_per_day: 10\n');
        expect(overBudget(today, capOrigin({ max_usd_per_day: 10, usd_per_day_from: 'team' }, repo), 1)).toContain('The cap is $10.00, set by review.reviewer.max_usd_per_day in rigour.yml. To change it, set review.reviewer.max_usd_per_day in rigour.yml');
    });

    it("says a person's own lower cap is theirs, and that rigour.yml's is the most it can be", () => {
        yml('review:\n  reviewer:\n    max_usd_per_day: 25\n');
        const reason = overBudget({ runs: 1, usd: 5 }, capOrigin({ max_usd_per_day: 5, usd_per_day_from: 'user' }, repo), 1);
        expect(reason).toContain('The cap is $5.00, your own reviewer.max_usd_per_day (~/.rigour/settings.json), lower than rigour.yml\'s.');
        expect(reason).toContain('review.reviewer.max_usd_per_day in rigour.yml is the most it can be');
    });

    it('claims no source it cannot tell: a silent rigour.yml with a cap other than the default, or one that does not parse', () => {
        const generic = 'The cap is $1.00: review.reviewer.max_usd_per_day in rigour.yml, $10 by default when it does not set it.';
        expect(overBudget({ runs: 0, usd: 1.5 }, capOrigin({ max_usd_per_day: 1, usd_per_day_from: 'team' }, repo), 1)).toContain(generic);
        yml('review: [unclosed\n');
        expect(overBudget({ runs: 0, usd: 1.5 }, capOrigin({ max_usd_per_day: 1, usd_per_day_from: 'team' }, repo), 1)).toContain(generic);
    });
});
