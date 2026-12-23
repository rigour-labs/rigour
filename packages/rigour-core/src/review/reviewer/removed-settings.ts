/**
 * Settings the reviewer no longer has: the panel, the orchestrator and the second look. A rigour.yml, a person's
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
    const team = teamReviewer(root, ref);
    const person = (user ?? {}) as { orchestrator?: unknown; reviewer?: { panel?: unknown } };
    const notes = [
        ...Object.keys(GONE).filter(key => on(team[key])).map(key => `review.reviewer.${key}: ${team[key]} in rigour.yml does nothing: ${GONE[key]}`),
        ...(['panel', 'orchestrator'] as const).filter(key => on(env[FROM_ENV[key]])).map(key => `${FROM_ENV[key]} does nothing: ${GONE[key]}`),
        ...(on(person.reviewer?.panel) ? [`reviewer.panel in your own settings does nothing: ${GONE.panel}`] : []),
        ...(on(person.orchestrator) ? [`orchestrator in your own settings does nothing: ${GONE.orchestrator}`] : []),
    ];
    const required = team.panel === 'required' && !(team.mode === 'full' && team.mode_required === true)
        ? 'rigour.yml sets review.reviewer.panel: required, and the panel was removed. To keep requiring two judges, set `mode: full` and `mode_required: true` in its place'
        : undefined;
    return { notes, ...(required ? { required } : {}) };
}

/** `review.reviewer` as rigour.yml writes it: the schema leaves out the keys it does not know. */
function teamReviewer(root: string, ref: string | undefined): Record<string, unknown> {
    try {
        const text = ref ? readStateFile(root, 'rigour.yml', ref) : fs.readFileSync(path.join(root, 'rigour.yml'), 'utf8');
        const reviewer = text ? yaml.parse(text)?.review?.reviewer : undefined;
        return reviewer && typeof reviewer === 'object' ? reviewer : {};
    } catch {
        return {}; // no rigour.yml, or one that does not parse: the command that read it has already said so
    }
}
