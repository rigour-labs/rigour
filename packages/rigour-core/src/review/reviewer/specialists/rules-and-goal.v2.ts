import type { StepId } from '../prompt.js';

/** Specialist v2: what this team and this pull request asked for (claims, team lessons, repository rules and the declared goal). */
export const RULES_AND_GOAL_V2 = {
    id: 'rules-and-goal',
    version: 2,
    title: 'claims, team lessons, repository rules and the declared goal',
    steps: ['claims', 'lessons', 'rules', 'goal'] satisfies StepId[],
    classes: ['stale-claim', 'repo-rule'],
    focus: 'Check every claim in a touched comment or the description, every team lesson served, every repository rule served (by id), and every declared goal item if the goal step is present. Report only stale-claim and repo-rule findings.',
};
