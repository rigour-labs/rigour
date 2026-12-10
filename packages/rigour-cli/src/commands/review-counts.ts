/**
 * The counts at the top of `rigour review --json`. `total_failures` is every finding the checks kept for the changed
 * files; `failures` lists only those that must be fixed on the changed lines, so the two differ by design. The parts
 * in between are each counted (or listed) here, so the numbers add up instead of looking like a mismatch.
 */
import type { ReviewResult } from '@rigour-labs/core';

export function failureCounts(result: ReviewResult) {
    return {
        total_failures: result.report?.failures.length ?? 0,
        filtered_failures: result.findings.length,
        unlocated_failures: result.unlocated,
        outside_changed_lines: result.excludedOutsideChangedLines,
    };
}
