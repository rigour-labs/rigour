/** Config loading shared by the review commands. */
import fs from 'fs-extra';
import path from 'path';
import yaml from 'yaml';
import { ConfigSchema, loadCountedConfig, looserLine, readStateFile, type Config } from '@rigour-labs/core';

/** A mistake in how the command was called (exit code 2), not an internal error. */
export class UsageError extends Error {}

/** The config file a command reads: the one named by -c, else rigour.yml at the repository root. */
function configFile(cwd: string, options: { config?: string }): string {
    return options.config ? path.resolve(cwd, options.config) : path.join(cwd, 'rigour.yml');
}

/**
 * rigour.yml, the file named by -c, or Rigour's defaults when the repository has none.
 * With `trustedRef`, the file as of that commit: a change cannot loosen the review of itself.
 */
export async function loadConfig(cwd: string, options: { config?: string }, trustedRef?: string): Promise<Config> {
    if (trustedRef) {
        const rel = repositoryPath(cwd, configFile(cwd, options));
        const content = rel === undefined ? null : readStateFile(cwd, rel, trustedRef);
        // A named file is read as of the base too, so a change cannot choose its own settings. One the base does not
        // hold (or one outside the repository) is refused, never silently replaced by the defaults.
        if (content === null && options.config) throw new UsageError(baseConfigMissing(options.config, trustedRef));
        return ConfigSchema.parse(content === null ? {} : yaml.parse(content));
    }
    const configPath = configFile(cwd, options);
    if (await fs.pathExists(configPath)) return ConfigSchema.parse(yaml.parse(await fs.readFile(configPath, 'utf-8')));
    if (options.config) throw new UsageError(`Config file not found: ${configPath}`);
    return ConfigSchema.parse({});
}

/**
 * The settings `rigour review` goes by: loadConfig's, and for the checkout's own rigour.yml as the stop hook and the
 * push gate count it (core counted-config.ts), so the three agree. What does not count is said on stderr.
 */
export async function reviewConfig(cwd: string, options: { config?: string }, trustedRef?: string): Promise<Config> {
    if (trustedRef || options.config) return loadConfig(cwd, options, trustedRef);
    const { config, looser } = loadCountedConfig(cwd);
    if (looser.length) console.error(`Not counted, since no person is on record for it here: ${looser.map(looserLine).join('; ')}. A person allows one with: rigour allow <setting>`);
    return config;
}

/**
 * `file` relative to the repository at `cwd`, by its text, or undefined when it is outside it. No link below the
 * repository's root is ever followed: under `--independent` a change that turns rigour.yml, or a folder holding the
 * named file, into a link to a looser file would otherwise be judged by that file, read at the base. Only the path
 * down to the root is compared by real path (a temporary folder can be /var on one side and /private/var on the
 * other, and the repository may be named through a link to it): the shallowest folder on the path that is the root,
 * then the rest as written. `..x.yml` is a name, not a step out.
 */
function repositoryPath(cwd: string, file: string): string | undefined {
    const root = realOf(cwd) ?? path.resolve(cwd);
    const folders: string[] = [];
    for (let at = path.resolve(file); ; at = path.dirname(at)) {
        folders.unshift(at);
        if (path.dirname(at) === at) break;
    }
    const target = folders[folders.length - 1];
    for (const folder of folders.slice(0, -1)) {
        if (folder === path.resolve(cwd) || realOf(folder) === root) return path.relative(folder, target);
    }
    return undefined;
}

/** A path's real path, or undefined when it does not exist. */
function realOf(p: string): string | undefined {
    try {
        return fs.realpathSync(p);
    } catch {
        return undefined;
    }
}

function baseConfigMissing(file: string, ref: string): string {
    return `-c ${file}: with --independent --base, the config is read from the base commit (${ref.slice(0, 12)}), so a change cannot loosen its own review, and the base has no such file in this repository. Commit it to the base branch, or leave out -c to use the base's rigour.yml.`;
}

/** Which settings loadConfig read, for a report that must say what was checked: a path, `<path> at <ref>`, or `defaults`. */
export function configSource(cwd: string, options: { config?: string }, trustedRef?: string): string {
    const inRepository = repositoryPath(cwd, configFile(cwd, options));
    const rel = (inRepository ?? path.relative(cwd, configFile(cwd, options))).split(path.sep).join('/');
    if (trustedRef) return inRepository === undefined || readStateFile(cwd, inRepository, trustedRef) === null ? 'defaults' : `${rel} at ${trustedRef}`;
    return fs.existsSync(configFile(cwd, options)) ? rel : 'defaults';
}
