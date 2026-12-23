import type { StepId } from '../prompt.js';

/** Specialist v2: production cost (the read trace, nested scans and the production-cost part of the review). */
export const PRODUCTION_COST_V2 = {
    id: 'production-cost',
    version: 2,
    title: 'production cost: every read and every nested scan',
    steps: ['reads', 'scans', 'review'] satisfies StepId[],
    classes: ['production-cost'],
    focus: 'Trace every read the change adds or alters: rules known before it, a narrower source, bounded windows, keyset paging, the index that serves it, and any collection scanned once per item of another. Report only production-cost findings.',
};
