/** Seconds Claude Code waits for the push gate, as `rigour hooks init` installs it: the project's tests and the reviewer can take minutes. */
export const PUSH_HOOK_TIMEOUT_S = 1800;

/** A minute under the timeout the push hook is installed with, so a refusal is said before the agent gives up on the hook. */
const DEFAULT_GATE_TIMEOUT_MS = (PUSH_HOOK_TIMEOUT_S - 60) * 1000;

/** How long the gate's own run may take: RIGOUR_PUSH_GATE_TIMEOUT_MS, else a minute under the installed push hook's timeout. */
export function gateTimeout(env: NodeJS.ProcessEnv = process.env): number {
    const set = Number(env.RIGOUR_PUSH_GATE_TIMEOUT_MS);
    return Number.isFinite(set) && set > 0 ? set : DEFAULT_GATE_TIMEOUT_MS;
}
