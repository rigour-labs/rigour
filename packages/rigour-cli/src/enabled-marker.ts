/**
 * Whether a personal install switched Rigour on for a repository: a marker in its shared git directory. Dependency-free,
 * like hook-target.ts, so bin.ts can answer a machine hook's `--if-enabled` before the rest of Rigour loads: in a
 * repository nobody switched on, a hook then costs one `git rev-parse` and exits.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

export const ENABLED_MARKER = 'rigour-enabled';

/** The repository's shared git directory (the same for every worktree), or undefined outside one. */
export function gitCommonDir(cwd: string): string | undefined {
    try {
        const result = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8' });
        return result.status === 0 ? result.stdout.trim() : undefined;
    } catch {
        return undefined; // the directory is gone: no repository
    }
}

/** Whether Rigour is switched on for this repository by a personal install. */
export function enabledHere(cwd: string): boolean {
    const common = gitCommonDir(cwd);
    return !!common && fs.existsSync(path.join(common, ENABLED_MARKER));
}
