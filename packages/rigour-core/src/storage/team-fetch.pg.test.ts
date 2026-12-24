/**
 * Against a real PostgreSQL, when RIGOUR_TEST_DATABASE_URL names a database an administrator owns (skipped otherwise):
 * a note a person approved on one machine is in the briefing on another, whose agent never asked for it.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const URL = process.env.RIGOUR_TEST_DATABASE_URL;
const DATABASE = `rigour_fetch_${process.pid}`;

describe.skipIf(!URL)('what a teammate approved, on a real PostgreSQL', () => {
    let root = '';
    const saved = { ...process.env };
    const pg = async (connectionString: string) => new (await import('pg')).Pool({ connectionString });
    const as = (login: string) => { const url = new globalThis.URL(URL!); url.pathname = `/${DATABASE}`; if (login) { url.username = login; url.password = 'synthetic-pass'; } return url.toString(); };
    const LOGINS = { 'dev-a': `rigour_fetch_a_${process.pid}`, 'dev-b': `rigour_fetch_b_${process.pid}` };
    /** A person's machine: a Rigour home and a clone of its own, and modules read afresh (the store's place is fixed when they load). */
    const machine = (actor: 'dev-a' | 'dev-b') => {
        const [home, clone] = ['home', 'clone'].map(part => path.join(root, `${actor}-${part}`));
        fs.mkdirSync(home, { recursive: true });
        if (!fs.existsSync(clone)) {
            fs.mkdirSync(clone);
            execFileSync('git', ['-C', clone, 'init', '-q', '-b', 'main']);
            execFileSync('git', ['-C', clone, 'remote', 'add', 'origin', 'https://forge.example.com/example-org/widgets.git']);
        }
        Object.assign(process.env, {
            RIGOUR_HOME: home, RIGOUR_TEAM_DATABASE_URL: as(LOGINS[actor]), RIGOUR_ORGANIZATION_ID: 'example-org',
            RIGOUR_TEAM_ID: 'platform', RIGOUR_ACTOR_ID: actor, RIGOUR_TEAM_REPOSITORIES: 'forge.example.com/example-org/widgets',
        });
        vi.resetModules();
        return clone;
    };

    beforeAll(async () => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'team-fetch-pg-'));
        const admin = await pg(URL!);
        await admin.query(`CREATE DATABASE ${DATABASE}`);
        await admin.end();
        const { initializeTeamSchema } = await import('./team-store.js');
        await initializeTeamSchema(as(''));
        const team = await pg(as(''));
        for (const [actor, login] of Object.entries(LOGINS)) {
            await team.query(`CREATE ROLE ${login} LOGIN PASSWORD 'synthetic-pass'`);
            await team.query(`INSERT INTO rigour.memberships (db_role, organization_id, team_id, actor_id, role) VALUES ('${login}', 'example-org', 'platform', '${actor}', '${actor === 'dev-a' ? 'sme' : 'member'}')`);
        }
        await team.end();
        await initializeTeamSchema(as('')); // grants the members' logins their tables
    }, 60_000);

    afterAll(async () => {
        process.env = { ...saved };
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        const admin = await pg(URL!);
        await admin.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`);
        for (const login of Object.values(LOGINS)) await admin.query(`DROP ROLE IF EXISTS ${login}`);
        await admin.end();
    });

    it('is in the next brief of an agent on another machine, before it asks', async () => {
        const goal = { goal: 'retry the outbound http calls' };
        const clone = machine('dev-b');
        expect((await import('../brief/briefing.js')).buildBriefing(clone, goal).items).toEqual([]);

        const first = machine('dev-a');
        const lessons = await import('./lessons.js');
        const id = (await lessons.shareMemoryLesson(first, 'retry_policy', 'Wrap outbound HTTP calls in withRetry.'))!;
        await lessons.shareMemoryLesson(first, 'queue', 'Outbound HTTP calls go through a queue, not yet decided.');
        await lessons.transitionLesson(id, 'promoted', { visibility: 'team', queueSync: true });
        expect((await (await import('./team-fetch.js')).fetchTeamKnowledge(first)).error).toBeUndefined();

        machine('dev-b');
        const fetch = await import('./team-fetch.js');
        expect(await fetch.beginTeamFetch(clone)).toBe(true);
        expect((await fetch.fetchTeamKnowledge(clone)).error).toBeUndefined();
        const { briefingText, buildBriefing } = await import('../brief/briefing.js');
        const text = briefingText(buildBriefing(clone, goal));
        expect(text).toContain('1. [approved] Wrap outbound HTTP calls in withRetry. ("retry_policy", approved by the team on ');
        expect(text).not.toContain('not yet decided');
    }, 60_000);
});
