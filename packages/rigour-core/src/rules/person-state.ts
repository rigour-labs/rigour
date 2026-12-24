/**
 * What a person decided about the written rules on this machine, kept outside the repository (person/person-dir.ts): the
 * files in it say the same thing for the team, but an agent can write those. A decision found only in the working tree
 * counts once it is on the base the change is measured against, or when this record says a person made it here.
 */
import { changePersonFile, personDir, readPersonFile } from '../person/person-dir.js';
import { teamBase, teamText } from '../person/team-base.js';

const FILE = 'rule-decisions.json';

export interface PersonState {
    /** Keys of the broken rules a person accepted here, with their reason in .rigour/rule-overrides.json. */
    overrides: string[];
    /** Rule id to the mode a person set here, or `default` when they put it back to its wording. */
    modes: Record<string, string>;
}

/** The rule records' folder outside the repository, the same from any folder or worktree: an agent answers from wherever its shell is. */
export const ruleStateDir = personDir;

export function readPersonState(cwd: string): PersonState {
    const usable = (read: unknown): PersonState => {
        const state = read as Partial<PersonState> | null;
        return { overrides: Array.isArray(state?.overrides) ? state.overrides : [], modes: state?.modes && typeof state.modes === 'object' ? state.modes : {} };
    };
    return readPersonFile(cwd, FILE, usable, { overrides: [], modes: {} });
}

export const updatePersonState = (cwd: string, change: (state: PersonState) => void): void => changePersonFile(cwd, FILE, () => readPersonState(cwd), change);

/** A repository file as the change's base has it; null when it is not there. */
export const atBase = (cwd: string, rel: string): string | null => teamText(cwd, rel) ?? null;

export const baseRef = (cwd: string): string => teamBase(cwd) ?? 'HEAD';

/**
 * The agent this process runs under, by the variable each sets for the commands it starts; undefined for a person's own
 * shell. An editor's terminal is a person's: Cursor's sets CURSOR_TRACE_ID for both, so that one decides nothing here,
 * and Claude Code's editor extensions set CLAUDECODE there too, so with a terminal to answer at (`tty`) only
 * CLAUDE_CODE_CHILD_SESSION, which a tool call's shell alone carries, says it is the agent's. A hook of git's has a pipe
 * on stdin whoever pushes, so it says `tty` too. Codex names its sandbox only inside it, and its thread everywhere.
 */
export function agentRunning(env: NodeJS.ProcessEnv = process.env, tty = !!process.stdin.isTTY): string | undefined {
    if (env.CLAUDE_CODE_CHILD_SESSION === '1' || (env.CLAUDECODE === '1' && !tty)) return 'Claude Code';
    if (env.CURSOR_AGENT) return 'Cursor';
    if (env.CODEX_SANDBOX || env.CODEX_SANDBOX_NETWORK_DISABLED || env.CODEX_THREAD_ID || env.CODEX_CI) return 'Codex';
    if (env.GEMINI_CLI) return 'Gemini CLI';
    return env.CLINE_ACTIVE ? 'Cline' : undefined;
}
