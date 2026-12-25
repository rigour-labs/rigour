/** The fetch at a session's start: only with team mode set up, once a minute, and a failure is kept for doctor, never thrown. */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildBriefing } from '../brief/briefing.js';
import { beginTeamFetch, fetchTeamKnowledge, lastTeamFetch } from './team-fetch.js';

let repo: string;
beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'team-fetch-'));
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
});
afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const team = (url: Record<string, string>) => {
    for (const [name, value] of Object.entries({ RIGOUR_ORGANIZATION_ID: 'example-org', RIGOUR_TEAM_ID: 'platform', RIGOUR_ACTOR_ID: 'dev-a', ...url })) vi.stubEnv(name, value);
};

describe('the team fetch of a session', () => {
    it('starts only where team mode is set up, and never runs the command that gives the URL to find out', async () => {
        expect(await beginTeamFetch(repo)).toBe(false);
        const ran = path.join(repo, 'ran');
        team({ RIGOUR_TEAM_DATABASE_URL_COMMAND: `touch ${ran}` });
        expect(await beginTeamFetch(repo)).toBe(true);
        expect(fs.existsSync(ran)).toBe(false);
    });

    it('is one for the sessions that start together, from any worktree', async () => {
        team({ RIGOUR_TEAM_DATABASE_URL: 'postgres://dev@127.0.0.1:1/team' });
        const now = Date.now();
        expect(await beginTeamFetch(repo, now)).toBe(true);
        expect(lastTeamFetch(repo)).toEqual({ startedAt: new Date(now).toISOString() });
        fs.mkdirSync(path.join(repo, 'src'));
        expect(await beginTeamFetch(path.join(repo, 'src'), now + 30_000)).toBe(false);
        expect(await beginTeamFetch(repo, now + 61_000)).toBe(true);
        expect(await beginTeamFetch(repo, now + 62_000, true)).toBe(true); // a new approval must reach the next checkout
        expect(await beginTeamFetch(repo, now + 63_000)).toBe(false);
    });

    it('keeps why it failed, and the briefing says nothing of it', async () => {
        team({ RIGOUR_TEAM_DATABASE_URL: 'postgres://dev@127.0.0.1:1/team' });
        const fetched = await fetchTeamKnowledge(repo);
        expect(fetched.error).toContain('ECONNREFUSED');
        expect(lastTeamFetch(repo)).toEqual(fetched);
        expect(buildBriefing(repo, { goal: 'retry the partner job' }).items).toEqual([]);
    });
});
