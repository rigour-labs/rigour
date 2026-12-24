/**
 * The settings as they count for an agent's work: rigour.yml in the working tree, with every setting that lets more
 * through than the team's copy (team-base.ts) does put back, unless a person's record says they changed it here. So an
 * agent held at the stop cannot turn off what holds it. Making a setting stricter always counts, and a repository
 * without a rigour.yml, or with nothing committed to compare with, is read as it is.
 */
import fs from 'fs';
import path from 'path';
import yaml from 'yaml';
import { ConfigSchema, type Config } from '../types/index.js';
import { readAsItIs, takeAsAPersons } from './counted.js';
import { decisionsOf, recordDecision, type Decision } from './decisions.js';
import { directionOf, loosens, type Direction } from './setting-direction.js';
import { teamText } from './team-base.js';

const FILE = 'rigour.yml';

export interface LooserSetting {
    /** `gates.security.enabled` */
    setting: string;
    /** What the team's copy says, and what the working tree says. */
    from: unknown;
    to: unknown;
}

export interface CountedConfig {
    config: Config;
    /** Loosened here with nobody on record for it: the team's value applies. */
    looser: LooserSetting[];
    /** Other settings that differ from the team's and count. */
    changed: string[];
}

type Values = Map<string, unknown>;

/** Every setting by its path; a list is one value. */
function flat(value: unknown, at = '', into: Values = new Map()): Values {
    if (value && typeof value === 'object' && !Array.isArray(value)) for (const [key, inner] of Object.entries(value)) flat(inner, at ? `${at}.${key}` : key, into);
    else into.set(at, value);
    return into;
}

function parse(text: string): Config | undefined {
    try {
        const read = ConfigSchema.safeParse(yaml.parse(text) ?? {});
        return read.success ? read.data : undefined;
    } catch {
        return undefined;
    }
}

/** A setting with the value it was given, as the person's record names it. */
export const settingKey = (setting: string, value: unknown): string => `${setting}=${JSON.stringify(value ?? null)}`;

/** The value a person last set here for each setting: a later one replaces it, and a no takes back the value it names. */
function allowedValues(decisions: Decision[]): Values {
    const allowed: Values = new Map();
    for (const { key, answer } of decisions) {
        const at = key.indexOf('=');
        const setting = key.slice(0, at);
        if (answer === 'yes') allowed.set(setting, JSON.parse(key.slice(at + 1)));
        else if (settingKey(setting, allowed.get(setting)) === key) allowed.delete(setting);
    }
    return allowed;
}

/** What the working tree loosens against the team's copy, and what else it changes. */
function compared(team: Config, here: Config): { looser: Array<LooserSetting & { direction: Direction }>; changed: string[] } {
    const [from, to] = [flat(team), flat(here)];
    const looser: Array<LooserSetting & { direction: Direction }> = [];
    const changed: string[] = [];
    for (const setting of new Set([...from.keys(), ...to.keys()])) {
        const values = { setting, from: from.get(setting), to: to.get(setting) };
        if (JSON.stringify(values.from) === JSON.stringify(values.to)) continue;
        const direction = directionOf(setting, values.from ?? values.to);
        if (loosens(direction, values.from, values.to)) looser.push({ ...values, direction });
        else if (direction !== 'silent') changed.push(setting);
    }
    return { looser, changed };
}

function withValue(config: Config, setting: string, value: unknown): void {
    const keys = setting.split('.');
    let at = config as unknown as Record<string, unknown>;
    for (const key of keys.slice(0, -1)) at = (at[key] ??= {}) as Record<string, unknown>;
    if (value === undefined) delete at[keys.at(-1)!];
    else at[keys.at(-1)!] = value;
}

const publicOf = ({ setting, from, to }: LooserSetting): LooserSetting => ({ setting, from, to });

/** `here` (the working tree's rigour.yml, parsed) as it counts. `text` is the file's own, so an unchanged one costs no parsing. */
function counted(cwd: string, here: Config, text: string | null): CountedConfig {
    const asIs: CountedConfig = { config: here, looser: [], changed: [] };
    if (readAsItIs(cwd)) return asIs;
    const teams = teamText(cwd, FILE);
    if (teams === undefined || teams === text) {
        takeAsAPersons(cwd, 'settings', 'setting', () => []);
        return asIs;
    }
    const team = parse(teams ?? '');
    if (!team) return asIs;
    const { looser, changed } = compared(team, here);
    if (takeAsAPersons(cwd, 'settings', 'setting', () => looser.map(s => settingKey(s.setting, s.to)))) return { ...asIs, changed };
    if (looser.length === 0) return { ...asIs, changed };
    const allowed = allowedValues(decisionsOf(cwd, 'setting'));
    const open = looser.filter(s => !allowed.has(s.setting) || loosens(s.direction, allowed.get(s.setting), s.to));
    if (open.length === 0) return { ...asIs, changed };
    const config = structuredClone(here);
    for (const s of open) withValue(config, s.setting, s.from);
    return { config, looser: open.map(publicOf), changed };
}

/**
 * The repository's rigour.yml, or the defaults, as it counts (counted). Throws when it is not a valid one; one that a
 * change broke is read as the team has it, so breaking the file is no way past what it says.
 */
export function loadCountedConfig(cwd: string): CountedConfig {
    let text: string | null = null;
    try {
        text = fs.readFileSync(path.join(cwd, FILE), 'utf8');
    } catch {
        // none here: the defaults
    }
    let here: Config;
    try {
        here = ConfigSchema.parse((text === null ? {} : yaml.parse(text)) ?? {});
    } catch (error) {
        const teams = readAsItIs(cwd) ? undefined : teamText(cwd, FILE);
        const team = teams ? parse(teams) : undefined;
        if (!team) throw error;
        return { config: team, looser: [{ setting: FILE, from: 'readable', to: 'not valid' }], changed: [] };
    }
    return counted(cwd, here, text);
}

/** Records that a person set these here. The caller has made sure one did. */
export function allowSettings(cwd: string, settings: Array<Pick<LooserSetting, 'setting' | 'to'>>, given: Pick<Decision, 'by' | 'via'>): void {
    for (const { setting, to } of settings) recordDecision(cwd, { kind: 'setting', key: settingKey(setting, to), answer: 'yes', ...given });
}

const shown = (value: unknown): string => (value === undefined ? 'not set' : JSON.stringify(value));

/** `gates.security.enabled: false (your team has true)`; for a list, only the entries that differ. */
export function looserLine({ setting, from, to }: LooserSetting): string {
    if (setting === FILE) return 'rigour.yml cannot be read as it is now, so your team\'s copy of it applies';
    if (!Array.isArray(from) || !Array.isArray(to)) return `${setting}: ${shown(to)} (your team has ${shown(from)})`;
    const only = (a: unknown[], b: unknown[]) => a.filter(item => !b.some(other => JSON.stringify(other) === JSON.stringify(item))).map(shown).join(', ');
    return `${setting}: ${[only(to, from) && `adds ${only(to, from)}`, only(from, to) && `drops ${only(from, to)}`].filter(Boolean).join(', ')}`;
}
