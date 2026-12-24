/**
 * Where a file of `.rigour/` that holds what the team learned or decided is read and written. A team that commits it
 * has one per checkout, and git carries it between them. A file nobody committed (a personal setup) is the same for
 * every worktree of the repository: a linked worktree uses the main checkout's, or, where the repository is bare, one in
 * the shared git directory. So a lesson approved in one worktree is known in the next.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { carryOver } from './carry-over.js';
import { writeJsonAtomic } from './file-lock.js';
import { gitignoreNamesRigour, isInside, sharedStateDir, type GitPlace } from './local-state.js';
import { linkedWorktrees, namesIn, repositoryOf, type Repository } from './worktrees.js';

const DIR = '.rigour';
/** What the team learned or decided. The rest of `.rigour/` (the backtest's ledger, the reviewed functions, an operator's scopes) is a checkout's own. */
const LEARNED = new Set(['review-lessons.json', 'dismissed.json', 'dismissed-review-items.json', 'outcomes.json', 'check-outcomes.json', 'compiled-checks.json', 'rule-overrides.json', 'rules']);
/** A backtest replays an old commit in a worktree of its own here (review/backtest.ts): it must not know what was learned since. */
const BACKTEST = 'rigour-backtest';

/** The path of `rel` (`.rigour/<name>`) for whoever works in `cwd`. Nothing is created. */
export function sharedFile(cwd: string, rel: string): string {
    const own = path.join(cwd, rel);
    const name = rel.replace(/\\/g, '/').split('/')[1];
    const repository = LEARNED.has(name) ? repositoryOf(cwd) : undefined;
    if (!repository || path.dirname(rel.replace(/\\/g, '/')) !== DIR) return own;
    if (repository.linked && (ofBacktest(repository, repository.here) || committedHere(repository, repository.here, name) || trackedInMain(repository, name))) return own;
    const target = repository.linked ? path.join(repositoryFolder(repository), name) : own;
    takeOverOldCopies(cwd, repository, name, target);
    return target;
}

/** The same path, with its folder made and, in a personal setup, kept out of git's sight. */
export function sharedFileToWrite(cwd: string, rel: string): string {
    const file = sharedFile(cwd, rel);
    const folder = path.dirname(file);
    if (path.basename(folder) === DIR) sharedStateDir(path.dirname(folder));
    else fs.mkdirSync(folder, { recursive: true });
    return file;
}

/** The folder a repository's uncommitted `.rigour/` files are in. */
function repositoryFolder({ common, main, inside }: Repository): string {
    return main ? path.join(main, inside, DIR) : path.join(common, 'rigour', 'shared', inside);
}

/** Whether a linked worktree is a backtest's: both paths as git wrote them, so a link on the way to one never hides it. */
function ofBacktest({ common }: Repository, { gitDir }: GitPlace): boolean {
    const top = linkedWorktrees(common).find(place => place.gitDir === gitDir)?.top;
    return !!top && isInside(path.join(common, BACKTEST), top);
}

/** Before the repository kept one copy, each worktree had its own: what those hold is taken into it, from any of them. */
function takeOverOldCopies(cwd: string, repository: Repository, name: string, target: string): void {
    const old = linkedWorktrees(repository.common).filter(place => !ofBacktest(repository, place)).map(place => ({ place, file: path.join(place.top, repository.inside, DIR, name) }));
    const counts = (file: string) => {
        const from = old.find(copy => file === copy.file || path.dirname(file) === copy.file);
        return !!from && !trackedInMain(repository, name) && !committedHere(repository, from.place, name);
    };
    const { common } = repository;
    if (name !== 'rules') return carryOver(cwd, { common, target, counts, files: () => old.map(copy => copy.file) });
    for (const rule of new Set(old.flatMap(copy => namesIn(copy.file).filter(n => n.endsWith('.json'))))) {
        carryOver(cwd, { common, target: path.join(target, rule), counts, files: () => old.map(copy => path.join(copy.file, rule)) });
    }
}

/** The main checkout's copy is the team's when git tracks it there: a branch without it gets it from git, not from here. */
function trackedInMain(repository: Repository, name: string): boolean {
    return !!repository.main && trackedBy({ gitDir: repository.common, top: repository.main }, repository.inside).has(name);
}

/** Whether the file goes with this checkout's commits: git tracks it, or a team setup would have it committed next. */
function committedHere({ inside }: Repository, place: GitPlace, name: string): boolean {
    const tracked = trackedBy(place, inside);
    if (tracked.has(name)) return true;
    return (tracked.has('rigour.yml') || gitignoreNamesRigour(place.top)) && !ignored(place, path.join(inside, DIR, name));
}

/** What git tracks in a checkout's `.rigour/`, as of its index `at` a moment. */
interface Tracked { at: string; names: string[] }
const trackedAt = new Map<string, Tracked>();
/** Kept beside the checkout's state too: each hook is a process of its own, and would otherwise ask git on every edit. */
const TRACKED_FILE = 'tracked-files.json';

/** The names git tracks in `.rigour/`, and rigour.yml; asked again only when the checkout's index was written since. */
function trackedBy({ gitDir, top }: GitPlace, inside: string): Set<string> {
    const index = fs.statSync(path.join(gitDir, 'index'), { throwIfNoEntry: false });
    const at = index ? `${index.mtimeMs}:${index.size}` : '';
    const key = `${gitDir}\u0000${inside}`;
    const kept = path.join(gitDir, 'rigour', inside ? path.join('in', inside) : '', TRACKED_FILE);
    const known = trackedAt.get(key) ?? readTracked(kept);
    if (known?.at === at) {
        trackedAt.set(key, known);
        return new Set(known.names);
    }
    const folder = path.join(inside, DIR).replace(/\\/g, '/');
    const listed = git(top, ['ls-files', '-z', '--', `:(literal)${folder}`, ':(literal)rigour.yml']).stdout.split('\0').filter(Boolean);
    const names = [...new Set(listed.map(file => (file.startsWith(`${folder}/`) ? file.slice(folder.length + 1).split('/')[0] : file)))];
    trackedAt.set(key, { at, names });
    try {
        if (at && fs.existsSync(path.dirname(kept))) writeJsonAtomic(kept, { at, names } satisfies Tracked);
    } catch { /* asked again next time */ }
    return new Set(names);
}

function readTracked(file: string): Tracked | undefined {
    try {
        const read = JSON.parse(fs.readFileSync(file, 'utf8'));
        return typeof read?.at === 'string' && Array.isArray(read.names) ? read : undefined;
    } catch {
        return undefined;
    }
}

const ignoredAt = new Map<string, boolean>();

function ignored(place: GitPlace, rel: string): boolean {
    const key = `${place.top}\u0000${rel}`;
    const known = ignoredAt.get(key) ?? git(place.top, ['check-ignore', '-q', '--', rel.replace(/\\/g, '/')]).status === 0;
    ignoredAt.set(key, known);
    return known;
}

/** git as if started by hand in `cwd`: run from a git hook, the variables git sets there name another checkout's index. */
function git(cwd: string, args: string[]): { status: number | null; stdout: string } {
    const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, GIT_PREFIX: _prefix, ...env } = process.env;
    const run = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 5000, env });
    return { status: run.status, stdout: run.stdout ?? '' };
}
