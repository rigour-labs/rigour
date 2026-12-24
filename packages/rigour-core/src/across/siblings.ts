/**
 * The other repositories of the same owner checked out beside this one: the folders next to its main checkout whose
 * `origin` has the same host and owner. Nothing else on the machine is looked at: a repository of another organization,
 * one of another Rigour profile, or one with no `origin` to tell, never is. Read from git's own files, with no process.
 */
import fs from 'fs';
import path from 'path';
import { checkoutOf, commonGitDir } from '../utils/local-state.js';
import { hookProfileConflict, hostPath } from '../utils/profile.js';
import { sshHostName } from '../utils/ssh-host.js';
import { linkedWorktrees, namesIn, repositoryOf } from '../utils/worktrees.js';

export interface Checkout {
    /** The repository's name at its host, without the owner. */
    repo: string;
    dir: string;
    /** The branch checked out there, none on a detached head. */
    branch?: string;
}

/** The most folders looked at beside a repository: a folder with more is not where someone keeps one team's code. */
const MAX_FOLDERS = 300;

/** Hosts that are what they say. Any other may be an alias of the ssh config, also one with a dot: `github.com-work`. */
const REAL_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org', 'ssh.dev.azure.com', 'codeberg.org']);

/** `github.com/acme` and `api` for `git@github.com:acme/api.git`; undefined with no origin, or one with no owner. */
export function originOf(dir: string): { owner: string; repo: string } | undefined {
    const common = commonGitDir(dir);
    let config = '';
    try {
        config = common ? fs.readFileSync(path.join(common, 'config'), 'utf8') : '';
    } catch {
        // a git directory that cannot be read has no origin to tell
    }
    const url = /^\s*\[remote "origin"\]([^[]*)/m.exec(config)?.[1].match(/^\s*url\s*=\s*(.+?)\s*$/m)?.[1];
    const [host, ...rest] = url ? hostPath(url).split('/') : [];
    // Two segments at least, an owner and a name; a path on this disk has no host to belong to.
    if (!host || rest.length < 2 || !/^[a-z0-9][a-z0-9.-]*$/.test(host)) return undefined;
    const real = REAL_HOSTS.has(host) || /^https?:/i.test(url!) ? host : (sshHostName(host) ?? host).replace(/^ssh\.github\.com$/, 'github.com');
    return { owner: `${real}/${rest[0]}`, repo: rest.slice(1).join('/') };
}

/** Every other repository of this one's owner beside it, each once: a clone on `prefer`'s branch before another of it. */
export function siblingsOf(cwd: string, prefer?: string): Checkout[] {
    const here = repositoryOf(cwd);
    const own = here && originOf(here.here.top);
    if (!here || !own) return [];
    const top = here.main ?? here.here.top;
    const parent = path.dirname(top);
    const found = new Map<string, Checkout>();
    for (const name of namesIn(parent).slice(0, MAX_FOLDERS)) {
        const dir = path.join(parent, name);
        if (dir === top || !fs.existsSync(path.join(dir, '.git'))) continue;
        const origin = originOf(dir);
        if (!origin || origin.owner !== own.owner || origin.repo === own.repo || hookProfileConflict(dir)) continue;
        const branch = checkoutOf(dir)?.branch;
        const known = found.get(origin.repo);
        if (!known || (prefer && branch === prefer && known.branch !== prefer)) found.set(origin.repo, { repo: origin.repo, dir, ...(branch ? { branch } : {}) });
    }
    return [...found.values()].sort((a, b) => (a.repo < b.repo ? -1 : 1));
}

/** Where a branch is checked out, in this folder or another worktree of its repository. */
export function checkedOutAt(dir: string, branch: string): string | undefined {
    const place = repositoryOf(dir);
    if (!place) return undefined;
    const tops = [...(place.main ? [place.main] : []), ...linkedWorktrees(place.common).map(w => w.top)];
    return tops.find(top => fs.existsSync(top) && checkoutOf(top)?.branch === branch);
}
