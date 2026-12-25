/**
 * What the team approved and decided, fetched when an agent's session starts, so a briefing holds it without the agent
 * asking. The fetch is a sync like any other (team-store.ts) in a process of its own: the first brief waits briefly for a fresh result.
 * What the last one did is kept for `rigour doctor`, since a briefing says nothing when the team database is away.
 */
import fs from 'fs';
import path from 'path';
import { writeJsonAtomic } from '../utils/file-lock.js';
import { commonGitDir } from '../utils/local-state.js';
import { assertOwnRepository } from '../utils/profile.js';
import { repoStateDir } from '../utils/user-state.js';
import { readTeamFile, syncTeamOutbox } from './team-store.js';

/** Sessions that start within this long of each other share a fetch. */
const FETCH_AGAIN_MS = 60_000;

export interface TeamFetch {
    startedAt: string;
    /** When it ended; absent while it runs, or when it was stopped before it could end. */
    endedAt?: string;
    /** Why it failed, in one line. */
    error?: string;
}

const recordFile = (cwd: string) => path.join(repoStateDir(commonGitDir(cwd) ?? cwd), 'team-fetch.json');

/** The last fetch a session here started; undefined before the first. */
export function lastTeamFetch(cwd: string): TeamFetch | undefined {
    try {
        const read = JSON.parse(fs.readFileSync(recordFile(cwd), 'utf8'));
        return typeof read?.startedAt === 'string' ? read : undefined;
    } catch {
        return undefined;
    }
}

/** Whether a session starting now should fetch, marking it as started: team mode is set up, and no other just did. The settings are only looked at, never a command run for the URL. */
export async function beginTeamFetch(cwd: string, now = Date.now(), approved = false): Promise<boolean> {
    if ((!approved && now - Date.parse(lastTeamFetch(cwd)?.startedAt ?? '') < FETCH_AGAIN_MS) || !(await teamModeGiven()) || !assertOwnRepository(cwd)) return false;
    record(cwd, { startedAt: new Date(now).toISOString() });
    return true;
}

/** Fetches (and sends what waits), and records how it went. Never throws. */
export async function fetchTeamKnowledge(cwd: string): Promise<TeamFetch> {
    const startedAt = lastTeamFetch(cwd)?.startedAt ?? new Date().toISOString();
    const failed = await syncTeamOutbox({ cwd }).then(() => undefined, (error: unknown) => String(error instanceof Error ? error.message : error).split('\n')[0].trim().slice(0, 200));
    const done: TeamFetch = { startedAt, endedAt: new Date().toISOString(), ...(failed ? { error: failed } : {}) };
    record(cwd, done);
    return done;
}

async function teamModeGiven(): Promise<boolean> {
    const { env } = process;
    const file = await readTeamFile();
    const given = (...values: unknown[]) => values.some(value => typeof value === 'string' && value.trim());
    return given(env.RIGOUR_TEAM_DATABASE_URL, env.RIGOUR_TEAM_DATABASE_URL_COMMAND, file.databaseUrl)
        && given(env.RIGOUR_ORGANIZATION_ID, file.organizationId) && given(env.RIGOUR_TEAM_ID, file.teamId) && given(env.RIGOUR_ACTOR_ID, file.actorId);
}

function record(cwd: string, fetch: TeamFetch): void {
    try {
        fs.mkdirSync(path.dirname(recordFile(cwd)), { recursive: true });
        writeJsonAtomic(recordFile(cwd), fetch);
    } catch {
        // doctor then says it never ran
    }
}
