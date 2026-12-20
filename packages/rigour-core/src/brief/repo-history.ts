/**
 * What the repository's own git history says about a task's files, for a briefing on a repository Rigour has no
 * record of yet: the files that usually change with them, and the recent fixes and reverts that touched them. One
 * bounded `git log` (the last HISTORY_COMMITS commits, merges left out), read once per process and HEAD.
 */
import { spawnSync } from 'child_process';
import path from 'path';

/** The commits a briefing reads, at most: enough to see a file's habits, bounded so a large repository stays fast. */
export const HISTORY_COMMITS = 2000;
/** A commit touching more files than this is a sweep (formatting, a rename, a dependency bump), not a sign of what goes together. */
const SWEEP_FILES = 50;
/** A subject that says the commit fixed or reverted something. */
const FIX_SUBJECT = /\b(fix(e[sd])?|revert(s|ed)?)\b/i;
/** A dependency bump a bot labels as a fix: about the lockfile, not about the code it touched. */
const DEPENDENCY_SUBJECT = /\(deps(-dev)?\)|\bdependenc(y|ies)\b/i;

export interface HistoryCommit {
    hash: string;
    /** Commit time, seconds since the epoch. */
    time: number;
    subject: string;
    files: string[];
}

const cache = new Map<string, HistoryCommit[]>();

/** The last HISTORY_COMMITS non-merge commits, newest first, each with the files it touched; [] outside git or on a timeout. */
export function recentHistory(cwd: string, max = HISTORY_COMMITS): HistoryCommit[] {
    const head = git(cwd, ['rev-parse', '-q', '--verify', 'HEAD']);
    if (!head) return [];
    const key = `${path.resolve(cwd)}\u0000${head}\u0000${max}`;
    const known = cache.get(key);
    if (known) return known;
    const log = git(cwd, ['log', '-n', String(max), '--no-merges', '--no-renames', '--name-only', '--format=%x1e%h%x1f%ct%x1f%s']);
    const commits = (log ?? '').split('\x1e').filter(Boolean).map(block => {
        const [header, ...files] = block.split('\n');
        const [hash, time, subject] = header.split('\x1f');
        return { hash, time: Number(time) || 0, subject: (subject ?? '').trim(), files: files.map(f => f.trim()).filter(Boolean) };
    }).filter(c => c.hash);
    cache.set(key, commits);
    return commits;
}

/** Commits that are not sweeps: the ones whose file lists say what changes together. */
function focused(commits: HistoryCommit[]): HistoryCommit[] {
    return commits.filter(c => c.files.length <= SWEEP_FILES);
}

/** How many focused commits touched each file. */
export function fileActivity(commits: HistoryCommit[]): Map<string, number> {
    const touches = new Map<string, number>();
    for (const c of focused(commits)) for (const f of c.files) touches.set(f, (touches.get(f) ?? 0) + 1);
    return touches;
}

/**
 * For each file, the focused commits whose subject shares a word with the goal, weighted by how many of the goal's
 * words the subject has: the files a task like this one usually changed.
 */
export function subjectMatches(commits: HistoryCommit[], words: string[]): Map<string, number> {
    const hits = new Map<string, number>();
    if (!words.length) return hits;
    for (const c of focused(commits)) {
        const tokens = c.subject.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? [];
        const shared = words.filter(w => tokens.some(t => t.startsWith(w) || (t.length >= 4 && w.startsWith(t)))).length;
        if (shared) for (const f of c.files) hits.set(f, (hits.get(f) ?? 0) + shared);
    }
    return hits;
}

export interface CoChange {
    file: string;
    /** Commits that touched one of the task's files and this one. */
    together: number;
}

/**
 * The files that most often changed in the same commit as any of `files`, and how many commits touched `files`. Ranked
 * by how tied a file is to them (together² / the file's own commits), so a lockfile or a config that changes with
 * everything ranks below the test that changes with these files alone; at least twice, and in at least one in twenty
 * of the commits that touched `files`.
 */
export function coChanged(commits: HistoryCommit[], files: string[], exists: (file: string) => boolean, limit = 3): { partners: CoChange[]; of: number } {
    const own = new Set(files);
    const counts = new Map<string, number>();
    let of = 0;
    for (const c of focused(commits)) {
        if (!c.files.some(f => own.has(f))) continue;
        of++;
        for (const f of c.files) if (!own.has(f)) counts.set(f, (counts.get(f) ?? 0) + 1);
    }
    const activity = fileActivity(commits);
    const least = Math.max(2, Math.ceil(of / 20));
    const partners = [...counts].filter(([, n]) => n >= least)
        .map(([file, together]) => ({ file, together, tie: (together * together) / (activity.get(file) ?? together) }))
        .sort((a, b) => b.tie - a.tie || b.together - a.together || a.file.localeCompare(b.file))
        .filter(p => exists(p.file)).slice(0, limit).map(({ file, together }) => ({ file, together }));
    return { partners, of };
}

/**
 * The newest focused commits whose subject says fix or revert (a dependency bump aside) and that touched `files`, those
 * on the first of `files` first; when none did, those that touched the files' folders, with `near` set to say so.
 */
export function pastFixes(commits: HistoryCommit[], files: string[], limit = 3): { fixes: HistoryCommit[]; near?: string[] } {
    const fixes = focused(commits).filter(c => FIX_SUBJECT.test(c.subject) && !DEPENDENCY_SUBJECT.test(c.subject));
    const rank = (c: HistoryCommit) => Math.min(...c.files.map(f => files.indexOf(f)).filter(i => i >= 0));
    const here = fixes.map((c, order) => ({ c, order, rank: rank(c) })).filter(x => Number.isFinite(x.rank))
        .sort((a, b) => a.rank - b.rank || a.order - b.order).slice(0, limit).map(x => x.c);
    if (here.length) return { fixes: here };
    const folders = [...new Set(files.map(f => path.posix.dirname(f)).filter(d => d !== '.'))];
    if (!folders.length) return { fixes: [] };
    const near = fixes.filter(c => c.files.some(f => folders.some(d => f.startsWith(`${d}/`)))).slice(0, limit);
    return near.length ? { fixes: near, near: folders } : { fixes: [] };
}

function git(cwd: string, args: string[]): string | undefined {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 5000, maxBuffer: 64 * 1024 * 1024 });
    return result.status === 0 ? result.stdout : undefined;
}
