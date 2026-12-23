/**
 * What the reviewer did, as anonymous opt-in telemetry (TELEMETRY.md): counts and buckets only, never code, file
 * names, finding text or ids. It answers which mode people ask for, what actually runs, and what it costs.
 */
import { costBucket } from '../../telemetry/telemetry.js';
import type { ReviewerResult } from '../reviewer.js';

export function reviewerUsage(result: ReviewerResult, trigger: string): Record<string, unknown> {
    const mode = result.mode;
    return {
        outcome: result.outcome,
        trigger,
        scope: result.scope,
        asked: mode?.asked,
        ran: mode?.ran,
        source: mode?.source,
        degraded: !!mode?.degraded,
        refused: mode?.refused?.length ?? 0,
        judges: result.reviewers.length,
        cached: result.cached,
        ...(result.cache ? { cache: result.cache } : {}),
        confirmed: result.items.length,
        notes: result.notes.length,
        dismissed: result.dismissed.length,
        runs: result.runs,
        cost_bucket: costBucket(result.costUsd),
        ...(mode?.nothing ? { nothing_to_review: true } : {}),
    };
}
