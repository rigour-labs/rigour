/**
 * Where Rigour keeps what belongs to a repository on this machine, whichever worktree or folder of it asks: the notes
 * agents saved and the corrections a person made to the credential scan. In the git directory every worktree shares
 * (`<git common dir>/rigour/`), beside the task threads; outside git, in `<cwd>/.rigour/`. What belongs to one checkout
 * is in utils/local-state.ts.
 *
 * Earlier versions kept a copy per worktree, and one per folder Rigour was started in. Those are taken in on first use.
 */
import fs from 'fs';
import path from 'path';
import { carriedBefore, carryOver, type OldCopies } from './carry-over.js';
import { holdsFile, LOCAL_STATE_ENTRIES, localStatePath, type GitPlace } from './local-state.js';
import { linkedWorktrees, namesIn, repositoryOf, type Repository } from './worktrees.js';

/** The path of `name` in the repository's state. Its folder is not created here. */
export function repositoryStatePath(cwd: string, name: string, keepOlder?: OldCopies['keepOlder']): string {
    const repository = repositoryOf(cwd);
    if (!repository) return localStatePath(cwd, name);
    const target = path.join(repository.common, 'rigour', name);
    carryOver(cwd, { common: repository.common, target, files: () => oldCopies(repository, name), ...(keepOlder ? { keepOlder } : {}) });
    return target;
}

/** Whether a file is in what the repository keeps for all its worktrees: the shared git directory's state, or the main checkout's `.rigour/`. */
export function inRepositoryState(cwd: string, file: string): boolean {
    const repository = repositoryOf(cwd);
    if (!repository) return false;
    const target = path.resolve(cwd, file);
    return [path.join(repository.common, 'rigour'), ...(repository.main ? [path.join(repository.main, '.rigour')] : [])].some(dir => holdsFile(dir, target));
}

/** The copies each checkout had, and each folder of one: in its git directory, else as a version before that left it in `.rigour/`. */
function oldCopies(repository: Repository, name: string): string[] {
    const { common, main, here, inside } = repository;
    const checkouts: GitPlace[] = [...(main ? [{ gitDir: common, top: main }] : []), ...linkedWorktrees(common)];
    return checkouts.flatMap(({ gitDir, top }) => {
        const state = path.join(gitDir, 'rigour');
        const folders = foldersIn(path.join(state, 'in')).map(folder => path.join('in', folder));
        const asked = top === here.top && inside ? [path.join('in', inside)] : [];
        return [...new Set(['', ...folders, ...asked])].map(folder => {
            const kept = path.join(state, folder, name);
            const before = path.join(top, path.relative('in', folder || 'in'), '.rigour', name);
            // The main checkout's kept copy is the one copy now: it hides an older one only if that one was never its source.
            return fs.existsSync(kept) && !carriedBefore(common, before) ? kept : before;
        });
    });
}

/** The folders Rigour was started in, as it kept them: `packages`, `packages/web`. Not what it kept for each (a transaction's worktree is a whole checkout). */
function foldersIn(dir: string, under = ''): string[] {
    return namesIn(path.join(dir, under)).filter(name => !(LOCAL_STATE_ENTRIES as readonly string[]).includes(name) && fs.statSync(path.join(dir, under, name), { throwIfNoEntry: false })?.isDirectory())
        .flatMap(name => [path.join(under, name), ...foldersIn(dir, path.join(under, name))]);
}
