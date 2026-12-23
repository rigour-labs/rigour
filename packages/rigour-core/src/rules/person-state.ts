/**
 * What a person decided about the written rules on this machine, kept outside the repository (person/person-dir.ts): the
 * files in it say the same thing for the team, but an agent can write those. A decision found only in the working tree
 * counts once it is on the base the change is measured against, or when this record says a person made it here.
 */
import { branchBase } from '../gates/logic-drift-git-base.js';
import { changePersonFile, personDir, readPersonFile } from '../person/person-dir.js';
import { readStateFile } from '../review/trusted-state.js';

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

/** A repository file as the change's base has it (HEAD on the main branch or without one); null when it is not there. */
export function atBase(cwd: string, rel: string): string | null {
    return readStateFile(cwd, rel, baseRef(cwd));
}

export const baseRef = (cwd: string): string => branchBase(cwd)?.base ?? 'HEAD';

/**
 * The agent this process runs under, by the variable each sets for the commands it starts; undefined for a person's own
 * shell. An editor's terminal is a person's: Cursor's sets CURSOR_TRACE_ID for both, so that one decides nothing here.
 */
export function agentRunning(env: NodeJS.ProcessEnv = process.env): string | undefined {
    if (env.CLAUDECODE === '1') return 'Claude Code';
    if (env.CURSOR_AGENT) return 'Cursor';
    if (env.CODEX_SANDBOX || env.CODEX_SANDBOX_NETWORK_DISABLED) return 'Codex';
    if (env.GEMINI_CLI) return 'Gemini CLI';
    return env.CLINE_ACTIVE ? 'Cline' : undefined;
}
