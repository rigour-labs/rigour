/**
 * Who brought a file to what it says now, since an agent last wrote it: the person at this machine, or git carrying
 * someone else's work (a pull, a merge, a rebase, a checkout). Read from git's own record of what happened to HEAD in
 * this checkout (the reflog), with the commits' authors: a commit counts as the person's when they wrote it and it was
 * committed here after the agent's write. An agent's commit names it in a trailer; its own files are recorded again
 * after it commits (human-edits.ts), so what is left to compare is never its own work.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { checkoutGitDir, commonGitDir } from '../utils/local-state.js';

export interface WrittenAt {
    file: string;
    at: string;
    /** HEAD when the agent wrote, and the branch it was on (absent on an older record). */
    head?: string;
    branch?: string;
}

/** `person`: theirs to learn from. `git`: someone else's, or nothing a rule could come from. `elsewhere`: the agent's work is on another branch or in a stash, so not to be judged now. */
export type BroughtBy = 'person' | 'git' | 'elsewhere';

const REBASED = /^(?:rebase|pull\b.*rebase)/;
const AGENT_TRAILER = /^(?:co-authored-by|generated-by|assisted-by):.*\b(?:claude|codex|cursor|copilot|gemini|cline|windsurf|devin|aider)\b/im;

export function gitText(cwd: string, args: string[]): string | undefined {
    try {
        return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000, maxBuffer: 16 * 1024 * 1024 });
    } catch {
        return undefined;
    }
}

/** The branch checked out, read without a git process (every edit asks); undefined on a detached HEAD. */
export function branchNow(cwd: string): string | undefined {
    try {
        return /^ref: refs\/heads\/(.+?)\s*$/.exec(fs.readFileSync(path.join(checkoutGitDir(cwd) ?? '', 'HEAD'), 'utf8'))?.[1];
    } catch {
        return undefined;
    }
}

/** The commit checked out, read without a git process where git keeps it in a file (every edit asks); undefined before the first. */
export function headNow(cwd: string): string | undefined {
    const text = (dir: string | undefined, name: string) => fs.readFileSync(path.join(dir ?? '', name), 'utf8');
    try {
        const head = text(checkoutGitDir(cwd), 'HEAD').trim();
        const ref = /^ref: (\S+)$/.exec(head)?.[1];
        const common = commonGitDir(cwd);
        const loose = ref && fs.existsSync(path.join(common ?? '', ref)) ? text(common, ref).trim() : undefined;
        const sha = ref ? loose ?? text(common, 'packed-refs').split('\n').find(line => line.endsWith(` ${ref}`))?.split(' ')[0] : head;
        if (sha && /^[0-9a-f]{40,64}$/.test(sha)) return sha;
    } catch {
        // kept another way: git says
    }
    return gitText(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'])?.trim() || undefined;
}

interface Move { from: string; to: string; what: string }

/** What moved HEAD in this checkout since `at`, oldest first. The reflog keeps whole seconds. */
function movesSince(cwd: string, at: string): Move[] {
    const since = Math.floor((Date.parse(at) || 0) / 1000);
    let log: string;
    try {
        log = fs.readFileSync(path.join(checkoutGitDir(cwd) ?? '', 'logs', 'HEAD'), 'utf8');
    } catch {
        return [];
    }
    return log.split('\n').flatMap(line => {
        const read = /^([0-9a-f]+) ([0-9a-f]+) .*> (\d+) [+-]\d{4}\t(.*)$/.exec(line);
        return read && Number(read[3]) >= since ? [{ from: read[1], to: read[2], what: read[4] }] : [];
    });
}

interface Commit { sha: string; parents: number; authored: string; author: string; committer: string; message: string }

/** Commits as `git log` lists them for these arguments; undefined when git cannot (a commit gone, a shallow clone). */
function commits(cwd: string, args: string[]): Commit[] | undefined {
    const log = gitText(cwd, ['log', '--format=%H%x1f%P%x1f%at%x1f%ae%x1f%ce%x1f%B%x1e', ...args]);
    return log?.split('\x1e').map(entry => entry.trim()).filter(Boolean).map(entry => {
        const [sha, parents, authored, author, committer, message] = entry.split('\x1f');
        return { sha, parents: parents.split(' ').filter(Boolean).length, authored, author, committer, message: message ?? '' };
    });
}

/** Whether `me` wrote and committed this commit here: directly, or before a rebase carried it on. */
function madeHere(cwd: string, commit: Commit, moves: Move[], me: string): boolean {
    if (commit.author !== me || commit.committer !== me || commit.parents > 1) return false;
    const how = moves.filter(move => move.to === commit.sha).map(move => move.what);
    if (how.some(what => /^commit(?: \((?:amend|initial)\))?:/.test(what))) return true;
    if (!how.some(what => REBASED.test(what))) return false;
    // A rebase writes the commit anew and keeps who authored it and when: the same as one committed here since the agent's write.
    const own = moves.filter(move => /^commit/.test(move.what)).map(move => move.to);
    return own.length > 0 && !!commits(cwd, ['--no-walk', '--ignore-missing', ...own])?.some(c => c.author === commit.author && c.authored === commit.authored);
}

/** Commits a rebase only carried on from before the agent's write: written anew, with the same author, time and words. */
function notCarried(cwd: string, since: Commit[], write: WrittenAt, moves: Move[]): Commit[] {
    if (!write.head || !moves.some(move => REBASED.test(move.what))) return since;
    const before = commits(cwd, ['--max-count=50', write.head, '--', write.file]) ?? [];
    return since.filter(commit => !moves.some(move => move.to === commit.sha && REBASED.test(move.what)) || !before.some(c => c.author === commit.author && c.authored === commit.authored && c.message === commit.message));
}

/** Whether something was put in a stash since `at`. */
function stashedSince(cwd: string, at: string): boolean {
    try {
        return fs.statSync(path.join(commonGitDir(cwd) ?? '', 'refs', 'stash')).mtimeMs >= Date.parse(at);
    } catch {
        return false;
    }
}

const sameText = (a: string | undefined, b: string): boolean => a?.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');

/** Who changed `write.file` from what the agent left to `now`. */
export function broughtBy(cwd: string, write: WrittenAt, now: string, head: string | undefined): BroughtBy {
    const moves = movesSince(cwd, write.at);
    const movedAway = moves.some(move => move.what.startsWith('checkout: moving') && move.from !== move.to);
    if (movedAway && write.branch !== undefined && branchNow(cwd) !== write.branch) return 'elsewhere';
    const committed = sameText(head ? gitText(cwd, ['show', `HEAD:${write.file}`]) : undefined, now);
    if (head === write.head) {
        if (!committed) return 'person';
        // Back to what was committed: the work was thrown away or put aside, and neither says how it should have been done.
        return stashedSince(cwd, write.at) ? 'elsewhere' : 'git';
    }
    const since = commits(cwd, [write.head ? `${write.head}..HEAD` : 'HEAD', '--', write.file]);
    const me = gitText(cwd, ['config', 'user.email'])?.trim();
    const own = since && notCarried(cwd, since, write, moves);
    if (!own || !own.every(commit => !!me && madeHere(cwd, commit, moves, me))) return 'git';
    if (!committed) return 'person';
    // Amended here since the agent's own commit was recorded: the trailer is that commit's, the change is not.
    const amended = moves.some(move => move.to === own[0]?.sha && move.what.startsWith('commit (amend)'));
    return own.length > 0 && (amended || !AGENT_TRAILER.test(own[0].message)) ? 'person' : 'git';
}
