import type { StepId } from '../prompt.js';

/** Specialist v2: every earlier human review point (the prior points step). A new version is a new file; the record names the version. v1 named steps by number, and the numbers moved. */
export const PRIOR_POINTS_V2 = {
    id: 'prior-points',
    version: 2,
    title: 'earlier human review points',
    steps: ['prior-points'] satisfies StepId[],
    classes: [] as string[],
    focus: 'Judge every point of every human review as the prior points step asks, siblings included. Report findings only when a point is unresolved and you can show it; leave every other list empty.',
};
