import type { StepId } from '../prompt.js';

/** Specialist v2: correctness past the request (merge impact, journey, sibling parity and the correctness part of the review). */
export const CORRECTNESS_V2 = {
    id: 'correctness',
    version: 2,
    title: 'correctness: merge impact, the journey past the request, sibling parity',
    steps: ['merge-impact', 'journey', 'siblings', 'review'] satisfies StepId[],
    classes: ['correctness'],
    focus: 'Trace what the change does to state that outlives the request: retries, two runs at once, statuses that can move back, keys that change on edit, and every sibling that needs the same change. Report only correctness findings.',
};
