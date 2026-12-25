/** Use the existing worker. The first brief gets a bounded wait for a team sync already in progress. */
import { setTimeout as delay } from 'node:timers/promises';
import { beginTeamFetch, lastTeamFetch } from '@rigour-labs/core';
import { runBehind } from './behind.js';

export async function fetchTeamInBackground(cwd: string, reason: 'start' | 'brief' | 'approved' = 'start'): Promise<void> {
    try {
        if (await beginTeamFetch(cwd, Date.now(), reason === 'approved')) runBehind('team-fetch-worker', cwd);
        if (reason !== 'brief') return;
        const current = lastTeamFetch(cwd);
        if (!current || current.endedAt) return;
        const deadline = Date.parse(current.startedAt) + 5000;
        while (Date.now() < deadline && !lastTeamFetch(cwd)?.endedAt) await delay(50);
    } catch {
        // A failed refresh leaves the last local snapshot available.
    }
}
