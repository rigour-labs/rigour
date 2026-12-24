import { describe, expect, it } from 'vitest';
import { readiness, readinessJson, type ReviewResult, type ReviewerResult } from '@rigour-labs/core';
import { postCheckRun } from './review-check-run.js';
import type { ReviewReport } from './review-post.js';
import { summaryBody } from './review-post-summary.js';
import { storedVerdictDistrust } from './review-stored-trust.js';

const NOT_TRUSTED = 'not verified (stored verdict not trusted in enforcing run)';

const review = { status: 'PASS', findings: [], fileFindings: [], contextFindings: [], advisory: [], muted: 0, dismissed: 0, dismissedByGate: {},
    unlocated: 0, excludedOutsideChangedLines: 0, preexisting: 0, preexistingByCheck: {}, outsideChangeByCheck: {}, changedLines: {},
    report: { status: 'PASS', failures: [], summary: { 'ast-analysis': 'PASS' }, stats: {} }, gateErrors: [], controlFilesChanged: [], hints: [], covered: [], blockingByCheck: {} } as unknown as ReviewResult;

/** A clean stored verdict, as an imported bundle would leave one: what an enforcing run must not count. */
const stored = { outcome: 'passed', items: [], unverified: [], resolved: [], answerInReply: [], notes: [], advisory: [], disputed: [], dropped: [], dismissed: [], reviewers: ['claude'], cached: true,
    record: { version: 1, head: 'h', base: 'b', scope: 'full', at: '2026-10-19T10:00:00Z', judges: [], verified: { blocking: [], should_fix: [], rules: { served: 1, followed: 1, broken: 0, not_applicable: 0 }, lessons: { served: 0, applied: 0 }, prior_points: { open: 0, resolved: 1, answer_in_reply: 0 }, unverified: 0, notes: 0, disputed: 0 }, reported: { human_reviews: 1 }, people: { dismissed: 0 }, integrity: 'x' } } as unknown as ReviewerResult;

describe('a stored verdict in an enforcing run or CI', () => {
    it('is not trusted with --independent, in CI or with --ci; trusted on a developer\'s machine', () => {
        expect(storedVerdictDistrust({ independent: true }, {})).toBe('in enforcing run');
        expect(storedVerdictDistrust({ independent: true }, { GITHUB_ACTIONS: 'true' })).toBe('in enforcing run');
        expect(storedVerdictDistrust({}, { GITHUB_ACTIONS: 'true' })).toBe('in CI');
        expect(storedVerdictDistrust({}, { CI: '1' })).toBe('in CI');
        expect(storedVerdictDistrust({ ci: true }, {})).toBe('in CI');
        expect(storedVerdictDistrust({ githubSummary: true }, {})).toBe('in CI');
        expect(storedVerdictDistrust({}, { CI: 'false' })).toBeUndefined();
        expect(storedVerdictDistrust({}, {})).toBeUndefined();
    });

    it('reads not verified, never passed, in the summary comment and the check run', async () => {
        const ready = readinessJson(readiness({ review, reviewer: stored, receipt: null, reviewerAsked: false, storedNotTrusted: storedVerdictDistrust({ independent: true }, {}) }));
        const report: ReviewReport = { status: 'PASS', failures: [], readiness: ready };
        const summary = summaryBody(report, 0, 0, 0);
        expect(summary).toContain(NOT_TRUSTED);
        expect(summary).toContain('| team rules | 0 |');
        expect(summary).not.toMatch(/stored verdict on this commit/);
        let posted: any;
        const fetchImpl = async (url: string, init: any = {}) => {
            if (init.method === 'POST') posted = JSON.parse(init.body);
            const json = url.includes('/commits/') ? { check_runs: [] } : { id: 1 };
            return { ok: true, status: 200, json: async () => json, text: async () => '' };
        };
        await postCheckRun(report, { token: 't', repo: 'acme/app', pr: 7, sha: 'abc123' }, fetchImpl);
        expect(posted.output.summary).toContain(NOT_TRUSTED);
    });
});
