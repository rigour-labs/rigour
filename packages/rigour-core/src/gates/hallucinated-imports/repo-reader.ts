/**
 * Reads a file by its path relative to the repository root: the working tree's, or, in an independent review, the
 * base commit's (git show), never the pull request's. What the pull request could steer to make its own change pass
 * (a tsconfig's extends, a lockfile's "installed" packages) is read at the base. A file over `maxBytes` is not read.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

export type RepoReader = (rel: string) => string | undefined;

const GIT_TIMEOUT_MS = 10_000;

export function repoReader(cwd: string, ref: string | undefined, maxBytes: number): RepoReader {
    if (!ref) {
        return rel => {
            try {
                const full = path.join(cwd, rel);
                return fs.statSync(full).size > maxBytes ? undefined : fs.readFileSync(full, 'utf8');
            } catch {
                return undefined;
            }
        };
    }
    return rel => {
        // Over maxBuffer git show is cut off and the read fails: not read, as for a file over the cap.
        const shown = spawnSync('git', ['show', `${ref}:${rel}`], { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: maxBytes });
        return shown.status === 0 && !shown.error ? shown.stdout : undefined;
    };
}
