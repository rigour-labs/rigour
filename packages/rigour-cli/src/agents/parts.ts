/**
 * What Rigour adds at each moment of an agent's work, beside its checks (commands/hooks-run.ts): the one list every
 * agent's hooks run, whichever command they were installed with. A feature adds its part to a moment here.
 */
import { briefFiles } from './brief-files.js';
import { briefAtPrompt, briefAtStart, briefHelper } from './brief-task.js';
import { repositoryTopOf } from './brief-settings.js';
import { correctionsBeforeEdit } from './corrections-part.js';
import { otherRepositories } from './other-repositories.js';
import type { Part, Parts } from './moments.js';
import { askThroughCursor, takeAnswer } from './person-part.js';
import { PLAN_PARTS } from './plan-parts.js';
import { fetchTeamInBackground } from './team-fetch.js';

/** What the team approved and decided since, for the briefings to come: the start waits for none of it. */
const fetchTeam: Part = async event => {
    const root = repositoryTopOf(event.cwd);
    if (root) await fetchTeamInBackground(root);
    return undefined;
};

/** What one feature adds at many moments, beside what is listed here: holding the work to an approved plan (plan-parts.ts). */
const plan = (moment: keyof typeof PLAN_PARTS) => PLAN_PARTS[moment] ?? [];

export const PARTS: Parts = {
    start: [fetchTeam, briefAtStart, ...plan('start')],
    helper: [briefHelper, ...plan('helper')],
    prompt: [takeAnswer, briefAtPrompt, ...plan('prompt'), askThroughCursor],
    edit: [correctionsBeforeEdit, ...plan('edit'), briefFiles, otherRepositories],
    command: [briefFiles],
    edited: plan('edited'),
    ran: plan('ran'),
    asked: plan('asked'),
    other: plan('other'),
};

const BRIEFS = new Set<Part>([briefAtStart, briefHelper, briefAtPrompt, briefFiles, otherRepositories]);

/** The parts as an install without briefings runs them (`--no-brief`). */
export const partsFor = (brief: boolean): Parts => (brief ? PARTS : Object.fromEntries(Object.entries(PARTS).map(([moment, parts]) => [moment, parts.filter(part => !BRIEFS.has(part))])));
