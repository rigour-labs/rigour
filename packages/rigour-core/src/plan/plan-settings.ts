/**
 * Whether an approved plan holds the work here: the team's `plan.guard` in rigour.yml, and one person's own RIGOUR_PLAN
 * (an agent's shell cannot set a variable for the hooks). An agent can write rigour.yml, so a value that lets more
 * through than the base has is not used until it is there. Read when a plan is approved and kept with it: no edit
 * reads a setting.
 */
import { configAt } from '../review/config-at-base.js';
import { baseRef } from '../rules/person-state.js';
import { readStateFile } from '../review/trusted-state.js';
import { ConfigSchema, type Config } from '../types/index.js';
import yaml from 'yaml';

export interface PlanSettings { guard: 'off' | 'warn' | 'on'; lines: number; files: number }

const LEVEL = { off: 0, warn: 1, on: 2 };

function hereNow(cwd: string): Config['plan'] {
    try {
        return ConfigSchema.parse(yaml.parse(readStateFile(cwd, 'rigour.yml') ?? '') ?? {}).plan;
    } catch {
        return ConfigSchema.parse({}).plan; // a broken rigour.yml is reported by the checks
    }
}

export function planSettings(cwd: string, env: NodeJS.ProcessEnv = process.env): PlanSettings {
    const now = hereNow(cwd);
    const own = env.RIGOUR_PLAN?.trim().toLowerCase();
    const floor = now.guard === 'on' ? 'on' : configAt(cwd, baseRef(cwd))?.plan.guard ?? 'on';
    const team = LEVEL[now.guard] < LEVEL[floor] ? floor : now.guard;
    const guard = own === 'off' || own === 'warn' ? own : team;
    return { guard, lines: now.warn_lines, files: now.warn_files };
}
