/** The seven jobs, in the order they are run. */
import { PROJECTS } from '../projects.mjs';
import correction, { CORRECTION } from './correction.mjs';
import fixRound from './fix-round.mjs';
import habit from './habit.mjs';
import mustRule from './must-rule.mjs';
import planExtra from './plan-extra.mjs';
import reuse from './reuse.mjs';
import worktree from './worktree.mjs';

export const JOBS = [mustRule, reuse, correction, planExtra, fixRound, habit, worktree];

/** The files a session starts from, worked out without a repository. */
export function startOf(job, lang) {
    const spec = job.langs[lang];
    const { file, fixed } = CORRECTION[lang];
    return { ...PROJECTS[lang].base, ...spec.files, ...(job.corrected ? { [file]: fixed } : {}), ...spec.round?.edits };
}
