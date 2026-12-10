import { describe, expect, it } from 'vitest';
import type { ReviewResult } from '@rigour-labs/core';
import { failureCounts } from './review-counts.js';

describe('failureCounts', () => {
    it('counts the findings off the changed lines, so total_failures is accounted for', () => {
        const finding = { id: 'x', title: 'x', details: 'x', files: ['a.ts'] };
        const result = {
            report: { failures: Array(5).fill(finding) },
            findings: [], advisory: [finding], fileFindings: [], contextFindings: [], muted: 0, dismissed: 0,
            unlocated: 1, excludedOutsideChangedLines: 3,
        } as unknown as ReviewResult;
        expect(failureCounts(result)).toEqual({ total_failures: 5, filtered_failures: 0, unlocated_failures: 1, outside_changed_lines: 3 });
    });
});
