/** How the reviewer runs commands (git, gh, the agent CLIs); tests replace it. */
import path from 'path';
import { execa } from 'execa';
import { ghChildEnv, ghOfflineRefusal } from '../../utils/github-offline.js';

/**
 * `env` adds variables to the inherited environment; `unset` removes inherited ones the command must not see.
 * `detached` starts the command in a process group of its own, and `onSpawn` is told its pid: a caller that must end
 * everything the command started (a judge that runs code) kills the group.
 */
export type Exec = (command: string, args: string[], options: { cwd: string; timeoutMs: number; env?: Record<string, string>; unset?: string[]; detached?: boolean; onSpawn?: (pid: number) => void }) =>
    Promise<{ exitCode: number; stdout: string; stderr: string }>;

/** The most a command may write before it is stopped. */
const MAX_OUTPUT_MB = 64;

export const defaultExec: Exec = async (command, args, options) => {
    // RIGOUR_OFFLINE=1: a gh call that would reach public GitHub is not started; its caller reads the reason as stderr.
    const refused = command === 'gh' ? ghOfflineRefusal(args, options.cwd) : undefined;
    if (refused) return { exitCode: 1, stdout: '', stderr: refused };
    // Offline, a gh call reaches the GitHub Enterprise host the remotes agree on, as its check judged it (ghChildEnv).
    const host = command === 'gh' ? ghChildEnv(options.cwd) : {};
    if (host.GH_HOST) options = { ...options, env: { ...host, ...options.env } };
    // stdin is /dev/null, not an empty pipe: an agent CLI that reads stdin sees its end at once, and a command that exits
    // before an empty write lands (git rev-parse) cannot fail the run with EPIPE, as it did on Linux.
    const child = execa(command, args, { cwd: options.cwd, reject: false, timeout: options.timeoutMs, stdin: 'ignore', ...childEnv(options), maxBuffer: MAX_OUTPUT_MB * 1024 * 1024, ...(options.detached ? { detached: true } : {}) });
    if (options.onSpawn && child.pid) options.onSpawn(child.pid);
    const result = await child;
    // Stopped for writing too much, a command complains of the closed pipe: that is not the reason to give.
    if (/maxBuffer/i.test((result as { originalMessage?: string }).originalMessage ?? '')) return { exitCode: result.exitCode || 1, stdout: '', stderr: `${path.basename(command)} wrote more than Rigour reads (${MAX_OUTPUT_MB} MB)` };
    const stderr = String(result.stderr ?? '');
    // A command that could not start, timed out or was killed writes nothing itself: say which, never an empty failure.
    return { exitCode: result.exitCode ?? 1, stdout: String(result.stdout ?? ''), stderr: stderr || (result.failed ? failure(command, result, options.timeoutMs) : '') };
};

/**
 * Why a command failed without a word of its own, by its name only: execa's own message quotes the whole command line,
 * and an argument can be a secret (a header in a codex override, a prompt).
 */
function failure(command: string, result: { timedOut?: boolean; signal?: string | null; code?: string; exitCode?: number | null }, timeoutMs: number): string {
    const name = path.basename(command);
    if (result.timedOut) return `${name} timed out after ${timeoutMs} ms`;
    if (result.code) return `${name} could not start (${result.code})`;
    if (result.signal) return `${name} was killed (${result.signal})`;
    return `${name} failed (exit ${result.exitCode ?? 'unknown'})`;
}

/** The environment a command runs with: the inherited one plus `env`, minus `unset` (then nothing is inherited implicitly). */
function childEnv(options: { env?: Record<string, string>; unset?: string[] }): { env?: Record<string, string | undefined>; extendEnv?: boolean } {
    if (!options.unset?.length) return options.env ? { env: { ...process.env, ...options.env } } : {};
    // `unset` removes what is inherited; what the caller sets itself stays (git's GIT_CONFIG_KEY_0 names no secret).
    const env: Record<string, string | undefined> = { ...process.env };
    for (const name of options.unset) delete env[name];
    return { env: { ...env, ...options.env }, extendEnv: false };
}

/** Called while the reviewer works, so a slow run and a stuck one look different. */
export type Progress = (message: string) => void;

export const GH_TIMEOUT_MS = 60_000;

/** The named GitHub account's token for `gh`, when the person keeps several; otherwise gh's own. */
export async function githubEnv(cwd: string, account: string | undefined, exec: Exec): Promise<Record<string, string> | undefined> {
    if (!account || process.env.GH_TOKEN) return undefined;
    const token = await exec('gh', ['auth', 'token', '--user', account], { cwd, timeoutMs: GH_TIMEOUT_MS });
    return token.exitCode === 0 && token.stdout.trim() ? { GH_TOKEN: token.stdout.trim() } : undefined;
}

/**
 * The token to read GitHub with: an explicit one first (GH_TOKEN, GITHUB_TOKEN: CI, or a person's
 * own choice), then the named account's (review.github_account / RIGOUR_GITHUB_ACCOUNT), and the
 * gh CLI's active account only when no account is named, so a machine signed in to several
 * accounts never reads as the wrong one.
 */
export async function githubToken(cwd: string, account: string | undefined, exec: Exec): Promise<string> {
    return (await readToken(cwd, account, exec)).token;
}

/**
 * The token (as githubToken) and who it reads as, for a message that never shows the token: the named
 * account, the variable the token came from, or gh's active login (read from gh's local config, no network).
 */
export async function githubReader(cwd: string, account: string | undefined, exec: Exec): Promise<{ token: string; as: string }> {
    const { token, as } = await readToken(cwd, account, exec);
    if (as) return { token, as };
    const user = await exec('gh', ['config', 'get', 'user', '-h', 'github.com'], { cwd, timeoutMs: GH_TIMEOUT_MS });
    return { token, as: user.exitCode === 0 && user.stdout.trim() ? user.stdout.trim() : "gh's active account" };
}

/** The token, and where it came from when that is known without asking gh again (undefined: gh's active account). */
async function readToken(cwd: string, account: string | undefined, exec: Exec): Promise<{ token: string; as?: string }> {
    if (process.env.GH_TOKEN?.trim()) return { token: process.env.GH_TOKEN.trim(), as: 'the token in GH_TOKEN' };
    if (process.env.GITHUB_TOKEN?.trim()) return { token: process.env.GITHUB_TOKEN.trim(), as: 'the token in GITHUB_TOKEN' };
    const named = account?.trim();
    const read = await exec('gh', named ? ['auth', 'token', '--user', named] : ['auth', 'token'], { cwd, timeoutMs: GH_TIMEOUT_MS });
    if (read.exitCode === 0 && read.stdout.trim()) return { token: read.stdout.trim(), ...(named ? { as: named } : {}) };
    throw new Error(named
        ? `GitHub account ${named} is named for reading, but \`gh auth token --user ${named}\` gave no token: sign in to it with \`gh auth login\`, or set GITHUB_TOKEN.`
        : 'Set GITHUB_TOKEN or sign in with `gh auth login` (read access to the repository is enough).');
}

/** `gh --paginate` prints one JSON array per page. */
export function parseJsonArrays(text: string): any[] {
    try {
        return JSON.parse(`[${text.trim().replace(/\]\s*\[/g, '],[')}]`).flat();
    } catch {
        return [];
    }
}
