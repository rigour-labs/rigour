/**
 * What a person decided about the written rules on this machine, kept outside the repository (utils/user-state.ts): the
 * files in it say the same thing for the team, but an agent can write those. A decision found only in the working tree
 * counts once it is on the base the change is measured against, or when this record says a person made it here.
 *
 * It is a guard against an agent deciding for a person in passing, not a wall: an agent that runs as the same user could
 * write this file too. A review that reads the base alone (`--independent --base`, CI) is the one a change cannot steer.
 */
import fs from 'fs';
import path from 'path';
import { branchBase } from '../gates/logic-drift-git-base.js';
import { readStateFile } from '../review/trusted-state.js';
import { withFileLock, writeJsonAtomic } from '../utils/file-lock.js';
import { repositoryTop } from '../utils/profile.js';
import { repoStateDir } from '../utils/user-state.js';

const FILE = 'rule-decisions.json';

export interface PersonState {
    /** Keys of the broken rules a person accepted here, with their reason in .rigour/rule-overrides.json. */
    overrides: string[];
    /** Rule id to the mode a person set here, or `default` when they put it back to its wording. */
    modes: Record<string, string>;
}

/** This checkout's state outside the repository, the same from any folder of it: an agent answers from wherever its shell is. */
export const ruleStateDir = (cwd: string): string => repoStateDir(repositoryTop(cwd) ?? cwd);

const fileOf = (cwd: string) => path.join(ruleStateDir(cwd), FILE);

export function readPersonState(cwd: string): PersonState {
    try {
        const read = JSON.parse(fs.readFileSync(fileOf(cwd), 'utf8'));
        return { overrides: Array.isArray(read?.overrides) ? read.overrides : [], modes: read?.modes && typeof read.modes === 'object' ? read.modes : {} };
    } catch {
        return { overrides: [], modes: {} };
    }
}

export function updatePersonState(cwd: string, change: (state: PersonState) => void): void {
    const file = fileOf(cwd);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    withFileLock(file, 'the record of rule decisions', () => {
        const state = readPersonState(cwd);
        change(state);
        writeJsonAtomic(file, state, 0o600);
    });
}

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
