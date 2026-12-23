import { describe, expect, it } from 'vitest';
import type { ReviewerResult } from '../reviewer.js';
import { reviewerUsage } from './usage.js';

const item = { id: 'abcdef0123', kind: 'finding' as const, class: 'correctness', file: 'src/secret-path.ts', line: 2, issue: 'private text' };

describe('reviewer usage telemetry', () => {
    it('reports counts and buckets only: never file names, finding text or ids', () => {
        const result: ReviewerResult = { outcome: 'findings', items: [item], unverified: [], resolved: [], answerInReply: [], notes: [], advisory: [], disputed: [item, item], dropped: [], dismissed: [], reviewers: ['claude', 'codex', 'cursor'], scope: 'delta', cached: false, costUsd: 0.7, runs: 5,
            mode: { asked: 'panel', ran: 'panel', source: 'team', escalation: '2 risky changed function(s)' } };
        const usage = reviewerUsage(result, 'push');
        expect(usage).toEqual({ outcome: 'findings', trigger: 'push', scope: 'delta', asked: 'panel', ran: 'panel', source: 'team', degraded: false, escalation: 'all-judges', refused: 0, judges: 3, cached: false, confirmed: 1, disputed: 2, dropped: 0, notes: 0, dismissed: 0, runs: 5, cost_bucket: '$0.50-2' });
        const text = JSON.stringify(usage);
        for (const leak of ['secret-path', 'private text', 'abcdef0123']) expect(text).not.toContain(leak);
    });

    it('adds the orchestrator\'s counts, never its specialists\' names or its plan\'s text', () => {
        const result: ReviewerResult = { outcome: 'passed', items: [], unverified: [], resolved: [], answerInReply: [], notes: [], advisory: [], disputed: [], dropped: [], dismissed: [], reviewers: ['claude'], cached: false, runs: 2,
            mode: { asked: 'orchestrator', ran: 'orchestrator', source: 'user', specialists: { selected: ['correctness', 'cleanup'], returned: ['part 1: correctness', 'part 2: correctness, cleanup'], missing: [], limit: { judge: 'claude', chars: 400_000 }, plan: "over the judge's limit; ledger 900 chars, split needs 800 chars: 2 parts",
                passes: [{ specialists: ['correctness'], hunks: 3, chars: 100, readBeyondSlice: true }, { specialists: ['correctness', 'cleanup'], hunks: 2, chars: 90, readBeyondSlice: null }] } } };
        const usage = reviewerUsage(result, 'review');
        expect(usage).toMatchObject({ asked: 'orchestrator', parts: 2, passes: 2, split: true, fallback: false, nothing_to_review: false, beyond_slice: 1 });
        expect(reviewerUsage({ ...result, cached: true, cache: 'content' }, 'review')).toMatchObject({ cached: true, cache: 'content' });
        expect(reviewerUsage({ ...result, mode: { ...result.mode!, tier: { tier: 'strong', why: 'x', disabled: 'y' } } }, 'review')).toMatchObject({ tier: 'strong', tier_disabled: true, tier_escalated: false });
        expect(JSON.stringify(usage)).not.toMatch(/correctness|ledger/);
        // Two judges of one pass each split nothing, and one judge is one judge with the orchestrator too.
        const route = { judges: 2, passes: 1, why: { judges: 'x' }, line: 'secret-path' };
        const both = { ...result.mode!, escalation: 'x', route };
        expect(reviewerUsage({ ...result, mode: both }, 'review')).toMatchObject({ passes: 2, split: false, escalation: 'all-judges' });
        expect(JSON.stringify(reviewerUsage({ ...result, mode: { ...both, route: { ...route, judges: 1 } } }, 'review'))).toMatch(/one-judge(?!.*secret-path)/);
    });
});
