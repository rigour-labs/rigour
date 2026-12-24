/**
 * A team setting written from Studio: rigour.yml in the working tree, everything else in it as it was, never committed. Team
 * policy still reaches everyone through a reviewed commit, so the caller shows the diff to commit.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import YAML from 'yaml';
import { allowSettings, ConfigSchema, personOf } from '@rigour-labs/core';
import { editYaml } from './yaml-edit.js';

/**
 * Sets each key path to its value (`null` removes it: Rigour's default again) and returns the diff to commit. The whole
 * file must still be a valid rigour.yml before it is written. A missing file is created only when asked (`create`),
 * since that turns a personal install into the team's.
 */
export function writeTeamSettings(cwd: string, edits: Array<[string[], unknown]>, create: boolean): string {
    const file = path.join(cwd, 'rigour.yml');
    const exists = fs.existsSync(file);
    if (exists && fs.lstatSync(file).isSymbolicLink()) throw new Error('rigour.yml is a link: edit the file it points to directly');
    if (!exists && !create) throw new Error('there is no rigour.yml: creating one makes this the team\'s setup, so confirm it (create: true)');
    const before = exists ? fs.readFileSync(file, 'utf8') : '';
    const { errors } = YAML.parseDocument(before);
    if (errors.length) throw new Error(`rigour.yml does not parse: ${errors[0].message}`);
    const text = edits.reduce((now, [key, value]) => editYaml(now, key, value), before);
    const parsed = ConfigSchema.safeParse(YAML.parse(text) ?? {});
    if (!parsed.success) throw new Error(`that would not be a valid rigour.yml: ${parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    fs.writeFileSync(file, text);
    return diffOf(cwd, exists);
}

/** The same for a person in Studio: they are on record for what they set, so it counts here before the team has it (core counted-config.ts). */
export function personsTeamSettings(cwd: string, edits: Array<[string[], unknown]>, create: boolean): string {
    const diff = writeTeamSettings(cwd, edits, create);
    const now = ConfigSchema.parse(YAML.parse(fs.readFileSync(path.join(cwd, 'rigour.yml'), 'utf8')) ?? {}) as unknown as Record<string, unknown>;
    const valueOf = (key: string[]) => key.reduce<unknown>((at, name) => (at as Record<string, unknown> | undefined)?.[name], now);
    allowSettings(cwd, edits.map(([key]) => ({ setting: key.join('.'), to: valueOf(key) })), { by: personOf(cwd), via: 'studio' });
    return diff;
}

/** What the person will commit: git's diff of rigour.yml, or the whole new file. */
function diffOf(cwd: string, existed: boolean): string {
    if (!existed) return fs.readFileSync(path.join(cwd, 'rigour.yml'), 'utf8').split('\n').filter(Boolean).map(line => `+${line}`).join('\n');
    try {
        return execFileSync('git', ['diff', '--no-color', '--unified=1', '--', 'rigour.yml'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
            .split('\n').filter(line => /^[+-](?![+-])/.test(line) || line.startsWith('@@')).join('\n');
    } catch {
        return '';
    }
}
