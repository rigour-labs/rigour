/**
 * Settings the reviewer no longer has: the panel, the orchestrator, the second look, the cheap model for a low-risk change,
 * more judges on a risky change only, and the second run over changed units left out. A rigour.yml, a person's
 * settings or an environment that still turns one on loads as before, and the review says once per run that it does
 * nothing and what to set instead. A team that required the panel asked for two judges or no verdict: it gets no
 * verdict until it says so with the settings that remain, never a review by one judge that nobody was told about.
 */
import fs from 'fs';
import path from 'path';
import yaml from 'yaml';
import { loadSettings } from '../../settings.js';
import { readStateFile } from '../trusted-state.js';

export interface RemovedSettings {
    /** One line per removed setting still turned on. */
    notes: string[];
    /** Why there is no verdict: rigour.yml requires a panel. */
    required?: string;
}

const TWO_JUDGES = '`mode: full` asks two judges, and what either finds blocks';
const EVERY_JUDGE = 'adding judges only on a risky change was removed: every review asks the judges its `mode` names, and `mode: single` asks one';
/** What each did, in the words of its note. */
const GONE: Record<string, string> = {
    panel: `the panel was removed: ${TWO_JUDGES}`,
    orchestrator: 'the orchestrator was removed: one judge reads the whole change',
    second_look: 'the second look was removed',
};
const FROM_ENV = { panel: 'RIGOUR_REVIEWER_PANEL', orchestrator: 'RIGOUR_REVIEWER_ORCHESTRATOR' };

const on = (value: unknown) => value === true || (typeof value === 'string' && /^(1|on|true|yes|required)$/i.test(value.trim()));

/** `ref`: the commit an independent review reads its settings at. */
export function removedSettings(root: string, ref?: string, env: NodeJS.ProcessEnv = process.env, user: unknown = loadSettings()): RemovedSettings {
    const { coverage, reviewer } = teamReview(root, ref);
    const team = object(reviewer);
    const person = (user ?? {}) as { orchestrator?: unknown; reviewer?: { panel?: unknown; escalate?: unknown } };
    const cheap = team.tiers?.cheap;
    const notes = [
        ...Object.keys(GONE).filter(key => on(team[key])).map(key => `review.reviewer.${key}: ${team[key]} in rigour.yml does nothing: ${GONE[key]}`),
        ...(team.escalate === 'risk' ? [`review.reviewer.escalate: risk in rigour.yml does nothing: ${EVERY_JUDGE}`] : []),
        ...(cheap && typeof cheap === 'object' && Object.keys(cheap).length ? ['review.reviewer.tiers.cheap in rigour.yml does nothing: the cheap model for a low-risk change was removed: every review runs on the team\'s model (review.reviewer.models)'] : []),
        ...(on(coverage) ? ['review.coverage: true in rigour.yml does nothing: accounting for each changed unit, with a second run for those left out, was removed'] : []),
        ...(['panel', 'orchestrator'] as const).filter(key => on(env[FROM_ENV[key]])).map(key => `${FROM_ENV[key]} does nothing: ${GONE[key]}`),
        ...(on(person.reviewer?.panel) ? [`reviewer.panel in your own settings does nothing: ${GONE.panel}`] : []),
        ...(person.reviewer?.escalate === 'risk' ? [`reviewer.escalate: risk in your own settings does nothing: ${EVERY_JUDGE}`] : []),
        ...(on(person.orchestrator) ? [`orchestrator in your own settings does nothing: ${GONE.orchestrator}`] : []),
    ];
    const required = team.panel === 'required' && !(team.mode === 'full' && team.mode_required === true)
        ? 'rigour.yml sets review.reviewer.panel: required, and the panel was removed. To keep requiring two judges, set `mode: full` and `mode_required: true` in its place'
        : undefined;
    return { notes, ...(required ? { required } : {}) };
}

/** `review` as rigour.yml writes it: the schema leaves out the keys it does not know. */
function teamReview(root: string, ref: string | undefined): Record<string, any> {
    try {
        const text = ref ? readStateFile(root, 'rigour.yml', ref) : fs.readFileSync(path.join(root, 'rigour.yml'), 'utf8');
        return object(text ? yaml.parse(text)?.review : undefined);
    } catch {
        return {}; // no rigour.yml, or one that does not parse: the command that read it has already said so
    }
}

const object = (value: unknown): Record<string, any> => (value && typeof value === 'object' ? value as Record<string, any> : {});
