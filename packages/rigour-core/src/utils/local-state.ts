/**
 * Where Rigour keeps what belongs to one checkout on this machine: the event log, caches, the index of its files, the
 * findings it last reported, agent sessions, receipts. What belongs to the repository whichever worktree asks (the notes
 * agents saved, the credential scan's corrections) is in utils/repository-state.ts instead. Inside the checkout's git directory (`.git/rigour/`, or `.git/worktrees/<name>/rigour/` for a
 * linked worktree), which git never shows as a change and never commits, so a review or a brief leaves `git status`
 * as it found it. Outside a git repository there is no working tree to keep clean, and it stays in `<cwd>/.rigour/`.
 *
 * `.rigour/` in the working tree keeps only what a team may share on purpose, written by an explicit command:
 * dismissals, learned rules, the review ledger's export, the backtest ledger, compiled checks (sharedStateDir).
 *
 * Earlier versions kept machine-local state in `<cwd>/.rigour/`. Such a copy is still read: the first use of a name
 * copies it in (localStatePath) and leaves the old file where it is, and a review never counts it as part of a change
 * (isLocalStateFile).
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

/**
 * Every machine-local name Rigour uses under its state folder. A name here is never shared with a team, never a
 * setting, and never part of a reviewed change; `.rigour/<name>` in a working tree is an earlier version's copy.
 */
export const LOCAL_STATE_ENTRIES = [
    'adaptive-history.json', 'adversarial-regressions.yml', 'adversarial-report.json', 'agent-activity.jsonl',
    'agent-fixes', 'agent-session.json', 'agent-writes', 'attestation-latest.json', 'attestations',
    'checkpoint-metrics.jsonl', 'checkpoint-session.json', 'context-cache.json', 'context-events.jsonl',
    'context-scopes.jsonl', 'context-session.json', 'deep-runs.jsonl', 'dependency-graph.json',
    'deprecated-dependencies.json', 'dlp-feedback.json', 'dlp-last-block.json', 'events.jsonl',
    'execution-receipts.jsonl', 'firewall-decisions.jsonl', 'handoffs.jsonl', 'import-graph.json', 'index-status.json',
    'last-scan.json', 'mcp-settings.json', 'memory.json', 'model-usage.jsonl', 'patterns.changes.jsonl', 'patterns.json',
    'patterns.lookup.json', 'patterns.vectors.json',
    'reported-findings.json', 'review-ledger.jsonl', 'rigour.db', 'scan-cache.json', 'score-history.jsonl',
    'security-cache.json', 'state.json', 'stories.jsonl', 'transaction-current.json', 'transactions', 'worktrees',
] as const;

const LOCAL = new Set<string>(LOCAL_STATE_ENTRIES);

/** The working tree's Rigour folder: what a team may share. */
const SHARED_STATE_DIR = '.rigour';

export interface GitPlace {
    /** The checkout's own git directory (a linked worktree has its own, under the shared one). */
    gitDir: string;
    /** The top of the working tree. */
    top: string;
}

/**
 * The git directory of the checkout holding `cwd`, read from the filesystem: a `.git` folder, or a `.git` file naming
 * one (a linked worktree, a submodule). No git process, so a hook that asks on every tool call pays nothing for it.
 */
export function gitPlace(cwd: string): GitPlace | undefined {
    const start = path.resolve(cwd);
    let dir = start;
    for (;;) {
        const dotGit = path.join(dir, '.git');
        let stat: fs.Stats | undefined;
        try { stat = fs.statSync(dotGit); } catch { /* none here */ }
        let gitDir = stat?.isDirectory() ? dotGit : undefined;
        if (stat?.isFile()) {
            try {
                const named = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotGit, 'utf8'));
                if (named) gitDir = pathNamed(dir, named[1]);
            } catch { /* unreadable: keep looking up */ }
        }
        if (gitDir) {
            // A leftover .git/info or .git/rigour must not join unrelated folders into one
            // repository. Even a checkout with no commits has a HEAD file.
            if (dir !== start && !fs.existsSync(path.join(gitDir, 'HEAD'))) return undefined;
            return { gitDir, top: dir };
        }
        const parent = path.dirname(dir);
        if (parent === dir) return undefined;
        dir = parent;
    }
}

/** The top of the checkout holding `cwd`, and its own git directory (a linked worktree has its own), read from the filesystem; undefined outside a repository. */
export const checkoutTop = (cwd: string): string | undefined => gitPlace(cwd)?.top;
export const checkoutGitDir = (cwd: string): string | undefined => gitPlace(cwd)?.gitDir;

/**
 * The folder for this checkout's machine-local state: `<git dir>/rigour/`, or `<git dir>/rigour/in/<path>/` when `cwd`
 * is a folder inside the working tree (earlier versions kept a separate `.rigour/` there, so nothing is mixed up).
 * `<cwd>/.rigour/` outside a git repository. Not created here.
 */
export function localStateDir(cwd: string): string {
    const place = gitPlace(cwd);
    if (!place) return path.join(path.resolve(cwd), SHARED_STATE_DIR);
    const inside = path.relative(place.top, path.resolve(cwd));
    const root = path.join(place.gitDir, 'rigour');
    return inside && !inside.startsWith('..') && !path.isAbsolute(inside) ? path.join(root, 'in', inside) : root;
}

/**
 * A file or folder in this checkout's machine-local state. Where an earlier version left one by that name in
 * `<cwd>/.rigour/` and there is none here yet, it is copied in first, so history and caches carry over; the old copy
 * is left untouched, and outside a team setup `.rigour/` goes into `.git/info/exclude` so the leftovers stop showing
 * as untracked. The parent folder is not created: a writer creates it (`fs.mkdirSync(path.dirname(file))`).
 */
export function localStatePath(cwd: string, name: string): string {
    const target = path.join(localStateDir(cwd), name);
    const legacy = path.join(path.resolve(cwd), SHARED_STATE_DIR, name);
    if (target !== legacy && !fs.existsSync(target) && fs.existsSync(legacy)) {
        try {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.cpSync(legacy, target, { recursive: true });
            if (!isTeamSetup(cwd)) excludeSharedStateDir(cwd);
        } catch {
            // Best-effort: a checkout whose git directory cannot be written starts this state afresh.
        }
    }
    return target;
}

/**
 * Whether a repository path (`/`-separated, relative to the top of the working tree) is machine-local state an
 * earlier version wrote into `.rigour/`: never the user's change, never one of Rigour's settings.
 */
export function isLocalStateFile(rel: string): boolean {
    const parts = rel.replace(/\\/g, '/').split('/');
    return parts.length >= 2 && parts[0] === SHARED_STATE_DIR && LOCAL.has(parts[1]);
}

/** Whether `file` (absolute, or relative to `cwd`) is inside this checkout's machine-local state folder. */
export function inLocalState(cwd: string, file: string): boolean {
    return holdsFile(localStateDir(cwd), path.resolve(cwd, file));
}

/** Whether `target` is inside `dir`, however either path is spelled. */
export function holdsFile(dir: string, target: string): boolean {
    // The git directory's path comes from git, the file's from the caller: on Windows one can be a short (8.3) name of
    // the other (C:\Users\RUNNER~1 for C:\Users\runneradmin), so compare real paths when the plain ones differ.
    return isInside(dir, target) || isInside(realPath(dir), path.join(realPath(path.dirname(target)), path.basename(target)));
}

export function isInside(dir: string, target: string): boolean {
    const rel = path.relative(dir, target);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** The path with symlinks and short names resolved, or as given when it does not exist. */
export function realPath(p: string): string {
    try {
        return fs.realpathSync.native(p);
    } catch {
        return p;
    }
}

const EXCLUDE_LINE = '.rigour/';

/**
 * Adds `.rigour/` to the repository's `info/exclude` (inside the git directory, never committed) unless it is there.
 * The personal install's way of keeping Rigour's folder out of the repository; false outside a git repository.
 */
export function excludeSharedStateDir(cwd: string): boolean {
    const common = commonGitDir(cwd);
    if (!common) return false;
    const exclude = path.join(common, 'info', 'exclude');
    const text = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
    if (!text.split('\n').some(line => line.trim() === EXCLUDE_LINE)) {
        fs.mkdirSync(path.dirname(exclude), { recursive: true });
        fs.writeFileSync(exclude, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${EXCLUDE_LINE}\n`);
    }
    return true;
}

/** The checkout holding `at` (a folder, or a file that may not exist yet): its top and its branch, undefined on a detached head. */
export function checkoutOf(at: string): { top: string; branch?: string; gitDir: string } | undefined {
    const place = gitPlace(at);
    if (!place) return undefined;
    try {
        const branch = /^ref: refs\/heads\/(.+?)\s*$/.exec(fs.readFileSync(path.join(place.gitDir, 'HEAD'), 'utf8'))?.[1];
        // A repository that keeps its refs in a table writes `.invalid` here: only git can say.
        const named = branch === '.invalid' ? spawnSync('git', ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: place.top, encoding: 'utf8', timeout: 5000 }).stdout?.trim() : branch;
        return { ...place, ...(named ? { branch: named } : {}) };
    } catch {
        return place;
    }
}

/** The git directory every worktree of the repository shares (`commondir` names it from a linked worktree's own). */
export function commonGitDir(cwd: string): string | undefined {
    const place = gitPlace(cwd);
    return place && commonDirOf(place.gitDir);
}

/**
 * A path as git writes one in its own files: absolute, or relative to `base`, with forward slashes on every system,
 * and a line end after it.
 */
export function pathNamed(base: string, written: string, system: Pick<typeof path, 'resolve'> = path): string {
    return system.resolve(base, written.trim().replace(/^"(.*)"$/, '$1'));
}

/** The shared git directory behind a checkout's own: the same one for a main checkout, a submodule and a bare repository. */
export function commonDirOf(gitDir: string): string {
    try {
        return pathNamed(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8'));
    } catch {
        return gitDir;
    }
}

/**
 * The working tree's `.rigour/`, created for a file a team may share (a dismissal, a learned rule). A team setup
 * (`rigour setup --team`) commits rigour.yml or lists `.rigour/` patterns in .gitignore, and decides itself what is
 * committed. Anywhere else (a personal setup, or no setup yet) `.rigour/` is first added to `.git/info/exclude`, so it
 * never shows as an untracked change; `git add -f` still shares a file on purpose, and a tracked file stays tracked.
 */
export function sharedStateDir(cwd: string): string {
    const dir = path.join(path.resolve(cwd), SHARED_STATE_DIR);
    if (!isTeamSetup(cwd)) {
        try { excludeSharedStateDir(cwd); } catch { /* best-effort: the write itself still goes ahead */ }
    }
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

/** A team setup: rigour.yml is committed, or .gitignore at the top of the working tree names `.rigour`. */
export function isTeamSetup(cwd: string): boolean {
    const place = gitPlace(cwd);
    if (!place) return true; // no repository: nothing to keep out of one
    return gitignoreNamesRigour(place.top) || committed(place, 'rigour.yml');
}

/** Whether .gitignore at the top of a working tree says what of `.rigour` is committed: a team decided it. */
export function gitignoreNamesRigour(top: string): boolean {
    try {
        return /^\s*!?\/?\.rigour\b/m.test(fs.readFileSync(path.join(top, '.gitignore'), 'utf8'));
    } catch {
        return false; // no .gitignore
    }
}

/** Whether HEAD's tree holds `rel`. */
function committed(place: GitPlace, rel: string): boolean {
    return spawnSync('git', ['cat-file', '-e', `HEAD:${rel}`], { cwd: place.top, stdio: 'ignore', timeout: 5000 }).status === 0;
}
