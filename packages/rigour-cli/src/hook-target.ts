/**
 * The repository an agent hook acts on, found before the rest of Rigour loads (bin.ts), so that repository's profile
 * (home, team) is the one applied: a hook's payload names the agent's working directory, which need not be where the
 * hook process started. Dependency-free on purpose, like core's profile.ts: nothing here may load Rigour's state.
 */

/** The hooks that read an agent's payload on stdin. */
const PAYLOAD_HOOKS = new Set(['run', 'brief', 'brief-file', 'stop', 'push', 'check']);

export interface HookTarget {
    /** The folder whose profile applies. */
    dir: string;
    /** The payload, when this run is a hook that reads one: read here, and handed to the command (hook-input.ts). */
    stdin?: string;
}

/**
 * For `rigour hooks <payload hook>`: the payload and the repository it names; for anything else, `cwd`. `preset`: the
 * payload as Rigour's launcher already read it from stdin (launcher.ts), instead of reading stdin again.
 */
export async function hookTarget(args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env, input: NodeJS.ReadableStream & { isTTY?: boolean } = process.stdin, preset?: string): Promise<HookTarget> {
    if (!readsPayload(args)) return { dir: cwd };
    const stdin = preset ?? await readAll(input);
    return { dir: hookRepository(stdin, args.includes('--if-enabled'), env, cwd), stdin };
}

export function readsPayload(args: string[]): boolean {
    if (args[0] !== 'hooks' || !PAYLOAD_HOOKS.has(args[1])) return false;
    if (args.includes('--help') || args.includes('-h')) return false; // help is printed at once, never after stdin ends
    if (args[1] === 'push') return !args.includes('--git'); // git's pre-push sends refs, not a payload
    if (args[1] === 'check') return args.includes('--stdin');
    return true;
}

/**
 * The repository a hook runs for: with `--if-enabled`, the agent's project directory first (where that guard looks);
 * then the payload's cwd (Cursor names its workspace's folders instead); else where the hook started.
 */
export function hookRepository(payload: string, ifEnabled: boolean, env: NodeJS.ProcessEnv, fallback: string): string {
    if (ifEnabled && env.CLAUDE_PROJECT_DIR) return env.CLAUDE_PROJECT_DIR;
    try {
        const { cwd, workspace_roots: roots } = JSON.parse(payload || '{}') ?? {};
        for (const dir of [cwd, Array.isArray(roots) ? roots[0] : undefined]) if (typeof dir === 'string' && dir) return dir;
    } catch {
        // not JSON: no cwd in it
    }
    return fallback;
}

async function readAll(input: NodeJS.ReadableStream & { isTTY?: boolean }): Promise<string> {
    if (input.isTTY) return '';
    const chunks: Buffer[] = [];
    for await (const chunk of input) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return Buffer.concat(chunks).toString('utf8');
}

/**
 * Whether this command refuses to run in a checkout no profile can be chosen for: every command but the hooks (which
 * skip their records there), `rigour profile` (which says why), help and the version, and a run whose RIGOUR_HOME you
 * set yourself (profiles are off for it).
 */
export function refusesWithoutProfile(args: string[], env: NodeJS.ProcessEnv = process.env): boolean {
    if (env.RIGOUR_HOME && !env.RIGOUR_PROFILE) return false;
    if (args.length === 0 || ['hooks', 'profile', 'help'].includes(args[0])) return false;
    return !args.some(arg => ['--help', '-h', '--version', '-V'].includes(arg));
}
