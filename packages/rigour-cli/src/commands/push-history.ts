/**
 * The commits a push sends, each read on its own for credentials. The review checks the branch's net change, so a key
 * one commit adds and a later commit removes never shows in it, yet the push carries that commit, and the key with it,
 * into the remote's history. Every pushed commit's own added lines are scanned with the review's credential patterns
 * (core `findCredentials`); one that adds a credential refuses the push, in report-only too.
 */
import { spawnSync } from 'child_process';
import { findCredentials } from '@rigour-labs/core';

/** What a push sends: the commits reachable from `tips`, less what any remote already has and the `exclude` commits. */
export interface PushedRange {
    tips: string[];
    /** The commits the remote's refs are at now (git's pre-push hook says them), when known. */
    exclude: string[];
}

/** A credential a pushed commit adds. */
export interface PushedCredential { commit: string; subject: string; file: string; line: number; description: string; root: boolean }

export interface PushedCredentials {
    found: PushedCredential[];
    /** How many commits were read. */
    checked: number;
    /** Commits beyond the newest `limit`, not read (a first push of a long history). */
    unchecked: number;
}

/** The newest commits of a push that are read: a first push of a whole history stays bounded. */
export const PUSHED_COMMIT_LIMIT = 1000;

/** An agent's push, before git says what it sends: the checked-out commit, less what any remote has. */
export const HEAD_PUSH: PushedRange = { tips: ['HEAD'], exclude: [] };

/** The arguments that name the pushed commits for rev-list and log. */
function rangeArgs(repo: string, range: PushedRange): string[] {
    // A remote ref at a commit this clone never fetched cannot be excluded by name; --remotes still covers what was fetched.
    const known = range.exclude.filter(sha => git(repo, ['cat-file', '-e', `${sha}^{commit}`]).status === 0);
    return [...range.tips, ...known.map(sha => `^${sha}`), '--not', '--remotes'];
}

/**
 * The credentials the pushed commits add, commit by commit. Throws when git cannot list or read them: the caller fails
 * closed. A merge is read for what it adds beyond its parents (its conflict resolutions), never for what it merges.
 */
export function pushedCredentials(repo: string, range: PushedRange = HEAD_PUSH, limit = PUSHED_COMMIT_LIMIT): PushedCredentials {
    const args = rangeArgs(repo, range);
    const count = git(repo, ['rev-list', '--count', ...args]);
    if (count.status !== 0) throw new Error(`git rev-list failed: ${firstLine(count.stderr)}`);
    const total = Number(count.stdout.trim()) || 0;
    if (total === 0) return { found: [], checked: 0, unchecked: 0 };
    const log = git(repo, ['-c', 'core.quotePath=false', 'log', '-p', '--src-prefix=a/', '--dst-prefix=b/', '--cc', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', `--max-count=${limit}`, '--format=%x00%H%x00%P%x00%s', ...args]);
    if (log.status !== 0) throw new Error(`git log failed: ${firstLine(log.stderr)}`);
    return { found: credentialsInLog(log.stdout), checked: Math.min(total, limit), unchecked: Math.max(0, total - limit) };
}

/** The credentials in `git log -p --cc -U0 --format=%x00%H%x00%P%x00%s` output, in log order. */
export function credentialsInLog(output: string): PushedCredential[] {
    const found: PushedCredential[] = [];
    let commit = { sha: '', subject: '', root: false };
    let file: string | undefined;
    let parents = 1;
    let next = 0;
    let added: { text: string[]; lines: number[] } = { text: [], lines: [] };
    let inHunk = false;
    const flush = () => {
        if (file && added.text.length) {
            for (const hit of findCredentials(added.text.join('\n'), file, added.lines)) found.push({ commit: commit.sha, subject: commit.subject, file, line: hit.line, description: hit.description, root: commit.root });
        }
        added = { text: [], lines: [] };
    };
    for (const line of output.split('\n')) {
        if (line.startsWith('\0')) {
            flush();
            const [, sha = '', parentList = '', subject = ''] = line.split('\0');
            commit = { sha, subject, root: parentList.trim() === '' };
            file = undefined;
            inHunk = false;
            continue;
        }
        if (line.startsWith('diff --git ') || line.startsWith('diff --cc ') || line.startsWith('diff --combined ')) {
            flush();
            file = undefined;
            inHunk = false;
            continue;
        }
        if (!inHunk && line.startsWith('+++ ')) {
            const target = line.slice(4).replace(/^"(.*)"$/, '$1');
            file = target === '/dev/null' ? undefined : target.replace(/^b\//, '');
            continue;
        }
        const hunk = /^(@{2,}) .*?\+(\d+)(?:,\d+)? @{2,}/.exec(line);
        if (hunk) {
            inHunk = true;
            parents = hunk[1].length - 1;
            next = Number(hunk[2]);
            continue;
        }
        if (!inHunk || line.startsWith('\\')) continue;
        const prefix = line.slice(0, parents);
        if (prefix.length < parents) continue;
        // In the result only where no parent's column removes it; added by this commit where every column adds it.
        if (prefix.includes('-')) continue;
        if (/^\++$/.test(prefix)) {
            added.text.push(line.slice(parents));
            added.lines.push(next);
        }
        next++;
    }
    flush();
    return found;
}

/** The block lines for credentials pushed commits add: one per credential, then how to take them out of history. */
export function pushedCredentialLines(found: PushedCredential[]): { lines: string[]; help: string } {
    const lines = found.map(c => `- [CRITICAL] commit ${c.commit.slice(0, 7)} ("${c.subject.slice(0, 60)}") adds a credential: ${c.file}:${c.line} ${c.description}`);
    // git log lists the newest first: the last is the oldest commit to rewrite from.
    const oldest = found[found.length - 1];
    const rebase = oldest?.root ? 'git rebase -i --root' : `git rebase -i ${oldest?.commit.slice(0, 7)}~1`;
    const help = [
        'A commit keeps a credential in the history this push sends, even when a later commit removes it: removing it in a new commit is not enough.',
        `Take it out of history: \`${rebase}\`, mark ${found.length === 1 ? 'that commit' : 'those commits'} \`edit\` and remove the credential (or squash the branch into one commit without it), then push again.`,
        'Rotate the key: it was committed, and may already have been copied.',
    ].join('\n');
    return { lines, help };
}

function git(cwd: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
    return { status: result.error ? null : result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? String(result.error ?? '') };
}

function firstLine(text: string): string {
    return text.trim().split('\n')[0]?.slice(0, 300) ?? '';
}
