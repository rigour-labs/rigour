/**
 * At the start of an agent's session: fetches what the team approved and decided since, behind the session's back. The
 * session's first prompt is briefed from what this machine has already; the next brief, and the one before each file's
 * first edit, have what this brings.
 */
import { beginTeamFetch } from '@rigour-labs/core';
import { runBehind } from './behind.js';

/** Starts the fetch when team mode is set up here and no other session just did. Never waits for it, never fails. */
export async function fetchTeamInBackground(cwd: string): Promise<void> {
    try {
        if (await beginTeamFetch(cwd)) runBehind('team-fetch-worker', cwd);
    } catch {
        // the session goes on with what this machine has
    }
}
