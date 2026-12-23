import type { StepId } from '../prompt.js';

/** Specialist v2: what the change leaves behind (the redundancy step, and the dead-code, duplication and helper-bypass parts of the review). */
export const CLEANUP_V2 = {
    id: 'cleanup',
    version: 2,
    title: 'what the change leaves behind: redundancy, dead code, duplication, helpers bypassed',
    steps: ['redundancy', 'review'] satisfies StepId[],
    classes: ['dead-code', 'duplication', 'helper-bypass'],
    focus: 'Find what a fix made unnecessary and whether it was removed, exports nothing consumes (a test is not a consumer), code copied across sibling routes or runners, and links or ids built outside the helper that owns them. Report only those classes.',
};
