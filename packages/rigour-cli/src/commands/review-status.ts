import { reviewerBlocks, type ReviewerResult, type ReviewResult } from '@rigour-labs/core';

/**
 * The review's verdict, the same in `--json`'s `status` and in the exit code: the checks', and FAIL when the model
 * reviewer that was asked blocks a change the checks passed. A check that could not run stays ERROR.
 */
export function reviewStatus(result: Pick<ReviewResult, 'status'>, reviewer: ReviewerResult | undefined): ReviewResult['status'] {
    return result.status === 'PASS' && reviewer && reviewerBlocks(reviewer) ? 'FAIL' : result.status;
}
