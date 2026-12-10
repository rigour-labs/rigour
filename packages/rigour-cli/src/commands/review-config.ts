/** Config loading shared by the review commands. */
import fs from 'fs-extra';
import path from 'path';
import yaml from 'yaml';
import { ConfigSchema, readStateFile, type Config } from '@rigour-labs/core';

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
 * `file` relative to the repository at `cwd`, or undefined when it is outside it. Compared by real path (a temporary
 * folder can be /var on one side and /private/var on the other); `..x.yml` is a name, not a step out.
 */
function repositoryPath(cwd: string, file: string): string | undefined {
    const rel = path.relative(realFolder(cwd), realPath(file));
    return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? undefined : rel;
}

/**
 * `file` with its folder's real path and its own name, never following the file's own link: under `--independent`
 * a change that turns rigour.yml into a link to a looser file would otherwise be judged by that file, read at the base.
 */
function realPath(file: string): string {
    return path.join(realFolder(path.dirname(file)), path.basename(file));
}

/** A folder's real path (the repository's own, or the folder a config file sits in). */
function realFolder(folder: string): string {
    try {
        return fs.realpathSync(folder);
    } catch {
        return path.resolve(folder);
    }
}

function baseConfigMissing(file: string, ref: string): string {
    return `-c ${file}: with --independent --base, the config is read from the base commit (${ref.slice(0, 12)}), so a change cannot loosen its own review, and the base has no such file in this repository. Commit it to the base branch, or leave out -c to use the base's rigour.yml.`;
}

/** Which settings loadConfig read, for a report that must say what was checked: a path, `<path> at <ref>`, or `defaults`. */
export function configSource(cwd: string, options: { config?: string }, trustedRef?: string): string {
    const rel = path.relative(cwd, configFile(cwd, options)).split(path.sep).join('/');
    if (trustedRef) return readStateFile(cwd, rel, trustedRef) === null ? 'defaults' : `${rel} at ${trustedRef}`;
    return fs.existsSync(configFile(cwd, options)) ? rel : 'defaults';
}
