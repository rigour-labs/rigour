import { describe, expect, it } from 'vitest';
import type { ReviewerResult } from '../reviewer.js';
import { reviewerUsage } from './usage.js';

const item = { id: 'abcdef0123', kind: 'finding' as const, class: 'correctness', file: 'src/secret-path.ts', line: 2, issue: 'private text' };

describe('reviewer usage telemetry', () => {
    it('reports counts and buckets only: never file names, finding text or ids', () => {
        const result: ReviewerResult = { outcome: 'findings', items: [item], unverified: [], resolved: [], answerInReply: [], notes: [], advisory: [], dismissed: [], reviewers: ['claude', 'codex', 'cursor'], scope: 'delta', cached: false, costUsd: 0.7, runs: 5,
            mode: { asked: 'full', ran: 'full', source: 'team', escalation: '2 risky changed function(s)' } };
        const usage = reviewerUsage(result, 'push');
        expect(usage).toEqual({ outcome: 'findings', trigger: 'push', scope: 'delta', asked: 'full', ran: 'full', source: 'team', degraded: false, escalation: 'all-judges', refused: 0, judges: 3, cached: false, confirmed: 1, notes: 0, dismissed: 0, runs: 5, cost_bucket: '$0.50-2' });
        const text = JSON.stringify(usage);
        for (const leak of ['secret-path', 'private text', 'abcdef0123']) expect(text).not.toContain(leak);
    });

    it('says when nothing was left for a model, and which tier ran, never the route\'s text', () => {
        const result: ReviewerResult = { outcome: 'passed', items: [], unverified: [], resolved: [], answerInReply: [], notes: [], advisory: [], dismissed: [], reviewers: ['claude'], cached: false, runs: 2,
            mode: { asked: 'full', ran: 'none', source: 'user', nothing: 'only secret-path.lock' } };
        expect(reviewerUsage(result, 'review')).toMatchObject({ asked: 'full', ran: 'none', nothing_to_review: true });
        expect(reviewerUsage({ ...result, cached: true, cache: 'content' }, 'review')).toMatchObject({ cached: true, cache: 'content' });
        expect(reviewerUsage({ ...result, mode: { ...result.mode!, tier: { tier: 'strong', why: 'x', disabled: 'y' } } }, 'review')).toMatchObject({ tier: 'strong', tier_disabled: true, tier_escalated: false });
        const route = { judges: 1, why: { judges: 'x' }, line: 'secret-path' };
        expect(JSON.stringify(reviewerUsage({ ...result, mode: { asked: 'full', ran: 'single', source: 'team', escalation: 'x', route } }, 'review'))).toMatch(/one-judge(?!.*secret-path)/);
    });
});
