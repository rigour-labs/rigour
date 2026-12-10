import type { ReviewerResult } from '@rigour-labs/core';
import { describe, expect, it } from 'vitest';
import { reviewStatus } from './review-status.js';

const reviewer = (outcome: ReviewerResult['outcome']) => ({ outcome }) as ReviewerResult;

describe("rigour review's status", () => {
    it('is FAIL when the reviewer blocks a change the checks passed, as the exit code is: never PASS with exit 1', () => {
        expect(reviewStatus({ status: 'PASS' }, reviewer('findings'))).toBe('FAIL');
        expect(reviewStatus({ status: 'PASS' }, reviewer('unavailable'))).toBe('FAIL');
    });

    it("is the checks' own when the reviewer passes, was not asked, or a check could not run", () => {
        expect(reviewStatus({ status: 'PASS' }, reviewer('passed'))).toBe('PASS');
        expect(reviewStatus({ status: 'PASS' }, undefined)).toBe('PASS');
        expect(reviewStatus({ status: 'FAIL' }, reviewer('passed'))).toBe('FAIL');
        expect(reviewStatus({ status: 'ERROR' }, reviewer('findings'))).toBe('ERROR');
    });
});
