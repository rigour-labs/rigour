/**
 * Where a checkout's branch came from, read from git's own logs without a git process: the branch it was made from,
 * the name it had before, the branch a detached HEAD left. A plan follows the work through each of them.
 */
import fs from 'fs';
import path from 'path';
import { checkoutGitDir, commonGitDir } from '../utils/local-state.js';

export interface Made { at: number; commit: string }

const read = (file: string): string[] => {
    try {
        return fs.readFileSync(file, 'utf8').split('\n');
    } catch {
        return [];
    }
};
const branchLog = (top: string, branch: string): string => path.join(commonGitDir(top) ?? '', 'logs', 'refs', 'heads', ...branch.split('/'));
const headLog = (top: string): string[] => read(path.join(checkoutGitDir(top) ?? '', 'logs', 'HEAD'));

/** When the branch was made, and at which commit, by the first line of its own log; undefined when git keeps none. */
export function madeAt(top: string, branch: string): Made | undefined {
    const made = /^0+ ([0-9a-f]{40,64}) .*?> (\d+) /.exec(read(branchLog(top, branch))[0] ?? '');
    return made ? { commit: made[1], at: Number(made[2]) * 1000 } : undefined;
}

/** The branch this checkout was on when the new one was made with `git switch -c`: HEAD moved over without changing commit, as it was made. */
export function switchedFrom(top: string, branch: string, made: Made): string | undefined {
    for (const line of headLog(top)) {
        const moved = /^([0-9a-f]+) ([0-9a-f]+) .*> (\d+) [+-]\d{4}\tcheckout: moving from (\S+) to (\S+)$/.exec(line);
        if (moved && moved[5] === branch && moved[2] === made.commit && moved[1] === moved[2] && Math.abs(Number(moved[3]) * 1000 - made.at) <= 2000) return moved[4];
    }
    return undefined;
}

/** The names the branch had before `git branch -m`, the last one first, those of them that are no branch now. */
export function namesBefore(top: string, branch: string): string[] {
    const names = read(branchLog(top, branch)).flatMap(line => /\tBranch: renamed refs\/heads\/(\S+) to refs\/heads\/\S+$/i.exec(line)?.[1] ?? []);
    return names.reverse().filter(name => name !== branch && !fs.existsSync(branchLog(top, name)));
}

const UNDER_WAY = ['rebase-merge', 'rebase-apply', 'BISECT_START'];

/** The branch a detached HEAD was on before; undefined while git itself moves HEAD (a rebase, a bisect), and where it never was on one. */
export function detachedFrom(top: string): string | undefined {
    const dir = checkoutGitDir(top);
    if (!dir || UNDER_WAY.some(name => fs.existsSync(path.join(dir, name)))) return undefined;
    for (const line of headLog(top).reverse()) {
        const from = /\tcheckout: moving from (\S+) to \S+$/.exec(line)?.[1];
        if (from && !/^[0-9a-f]{40,64}$/.test(from)) return fs.existsSync(branchLog(top, from)) ? from : undefined;
    }
    return undefined;
}

/** Commits made on this branch since `at` (not merged or pulled into it), by the branch's own log; undefined when git keeps none. */
export function commitsMade(top: string, branch: string, at: string): string[] | undefined {
    const log = read(branchLog(top, branch));
    if (!log.length) return undefined;
    const since = Math.floor(Date.parse(at) / 1000);
    return log.flatMap(line => {
        const made = /^[0-9a-f]+ ([0-9a-f]+) .*> (\d+) [+-]\d{4}\t(?:commit(?: \((?:amend|initial)\))?|cherry-pick|revert|am):/.exec(line);
        return made && Number(made[2]) >= since ? [made[1]] : [];
    });
}
