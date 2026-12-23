/**
 * A repository and its checkouts, read from the files git keeps and with no git process, so a hook that asks on every
 * edit pays nothing for it: the git directory every worktree shares, the main checkout, and each linked worktree.
 */
import fs from 'fs';
import path from 'path';
import { commonDirOf, gitPlace, type GitPlace } from './local-state.js';

export interface Repository {
    /** The git directory every worktree shares. */
    common: string;
    /** The top of the main checkout; absent for a bare repository, which has none. */
    main?: string;
    /** The checkout asked about. */
    here: GitPlace;
    /** The folder asked about, from the top of its checkout; '' at the top. */
    inside: string;
    /** The checkout asked about is a linked worktree (`git worktree add`), not the main checkout. */
    linked: boolean;
}

export function repositoryOf(cwd: string): Repository | undefined {
    const here = gitPlace(cwd);
    if (!here) return undefined;
    const common = commonDirOf(here.gitDir);
    const linked = common !== here.gitDir;
    const main = linked ? mainCheckout(common) : here.top;
    return { common, ...(main ? { main } : {}), here, inside: path.relative(here.top, path.resolve(cwd)), linked };
}

/** Every linked worktree git has on record; one whose folder was deleted is there until git prunes it. */
export function linkedWorktrees(common: string): GitPlace[] {
    return namesIn(path.join(common, 'worktrees')).flatMap(name => {
        const gitDir = path.join(common, 'worktrees', name);
        const dotGit = textOf(path.join(gitDir, 'gitdir'));
        return dotGit ? [{ gitDir, top: path.dirname(pathNamed(gitDir, dotGit)) }] : [];
    });
}

/**
 * A path as git writes one in its own files: absolute, or relative to `base`, with forward slashes on every system,
 * and a line end after it.
 */
export function pathNamed(base: string, written: string, system: Pick<typeof path, 'resolve'> = path): string {
    return system.resolve(base, written.trim().replace(/^"(.*)"$/, '$1'));
}

/** The main checkout behind a shared git directory: beside it, or where its configuration says (a submodule's). */
function mainCheckout(common: string): string | undefined {
    const config = ['config', 'config.worktree'].map(name => textOf(path.join(common, name))).join('\n');
    if (/^\s*bare\s*=\s*true\s*$/im.test(config)) return undefined;
    const named = /^\s*worktree\s*=\s*(.+?)\s*$/im.exec(config)?.[1];
    const top = named ? pathNamed(common, named) : path.basename(common) === '.git' ? path.dirname(common) : undefined;
    return top && fs.existsSync(top) ? top : undefined;
}

function textOf(file: string): string {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return '';
    }
}

export function namesIn(dir: string): string[] {
    try {
        return fs.readdirSync(dir);
    } catch {
        return [];
    }
}
