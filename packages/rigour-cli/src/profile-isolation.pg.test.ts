/**
 * Against a real PostgreSQL, when RIGOUR_TEST_DATABASE_URL names a database an administrator owns (skipped otherwise):
 * two organizations' team databases, each reached through its own profile's URL command. What an agent shares in one
 * organization's repository goes to that organization's database only, and what that team published reaches only its
 * own repositories' agents. Each run works in two databases of its own. See profile-isolation.test.ts for the machine.
 */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Machine, mcpCalls } from './test/profile-machine.js';

const URL = process.env.RIGOUR_TEST_DATABASE_URL;
const ORGS = ['acme', 'globex'] as const;
const database = (org: string) => `rigour_profile_${org}_${process.pid}`;
const urlOf = (org: string) => { const url = new globalThis.URL(URL!); url.pathname = `/${database(org)}`; return url.toString(); };
/** What these tests use of the PostgreSQL driver. */
interface Pool { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>; end(): Promise<void> }
// The PostgreSQL driver is core's (optional) dependency, not this package's: load it from there.
const pool = (connectionString: string): Pool => {
    const { Pool } = createRequire(new globalThis.URL('../node_modules/@rigour-labs/core/package.json', import.meta.url))('pg') as { Pool: new (options: { connectionString: string }) => Pool };
    return new Pool({ connectionString });
};
const rows = async (org: string) => {
    const db = pool(urlOf(org));
    try {
        return (await db.query('SELECT organization_id, state, subject FROM rigour.lessons')).rows as Array<{ organization_id: string; state: string; subject: string }>;
    } finally {
        await db.end();
    }
};

describe.skipIf(!URL)("two organizations' team databases on one machine, on a real PostgreSQL", () => {
    let m: Machine;
    let acme = '';
    let globex = '';
    let plain = '';

    beforeAll(async () => {
        const admin = pool(URL!);
        for (const org of ORGS) {
            await admin.query(`DROP DATABASE IF EXISTS ${database(org)}`);
            await admin.query(`CREATE DATABASE ${database(org)}`);
        }
        await admin.end();
        const { initializeTeamSchema } = await import('@rigour-labs/core');
        for (const [org, team, actor] of [['acme', 'web', 'dev-a'], ['globex', 'core', 'dev-g']]) {
            await initializeTeamSchema(urlOf(org));
            const db = pool(urlOf(org));
            await db.query(`INSERT INTO rigour.memberships (db_role, organization_id, team_id, actor_id, role) VALUES (current_user, $1, $2, $3, 'sme')`, [org, team, actor]);
            await db.end();
        }
        m = new Machine();
        acme = m.repo('work/acme/api', 'https://github.com/acme/api');
        globex = m.repo('work/globex/api', 'https://github.com/globex/api');
        plain = m.repo('work/plain');
        const profile = (org: string, team: string, actor: string) => ({
            name: org, match: [`github.com/${org}/*`], home: m.at('homes', org),
            team: { organization: org, team, actor, repositories: [`github.com/${org}/*`], databaseUrlCommand: `echo ${urlOf(org)}` }, // no quotes: cmd.exe (Windows) would print them
        });
        m.profiles([profile('acme', 'web', 'dev-a'), profile('globex', 'core', 'dev-g')]);
    });

    afterAll(async () => {
        m?.remove();
        const admin = pool(URL!);
        for (const org of ORGS) await admin.query(`DROP DATABASE IF EXISTS ${database(org)} WITH (FORCE)`);
        await admin.end();
    });

    it("sends what an agent shares to its own organization's database only", async () => {
        const [saved] = await mcpCalls(m, acme, [['rigour_remember', { key: 'acme_orders', value: 'ACME-TEAM-CANDIDATE: orders are tenant scoped', scope: 'team' }]]);
        expect(saved).toContain('MEMORY STORED');
        await mcpCalls(m, globex, [['rigour_remember', { key: 'globex_jobs', value: 'GLOBEX-TEAM-CANDIDATE: jobs take a lock', scope: 'team' }]]);
        m.rigour(acme, ['team', 'sync']);
        m.rigour(globex, ['team', 'sync']);
        m.rigour(plain, ['team', 'sync']);
        expect((await rows('acme')).map(r => [r.organization_id, r.subject])).toEqual([['acme', 'acme_orders: ACME-TEAM-CANDIDATE: orders are tenant scoped']]);
        expect((await rows('globex')).map(r => [r.organization_id, r.subject])).toEqual([['globex', 'globex_jobs: GLOBEX-TEAM-CANDIDATE: jobs take a lock']]);
    }, 120_000);

    it("gives what one team published to its own repositories' agents, and to no other profile's or unprofiled repository's", async () => {
        const db = pool(urlOf('acme'));
        const now = Date.now();
        await db.query(
            `INSERT INTO rigour.lessons (id, organization_id, team_id, repository_id, actor_id, visibility, state, kind, subject, evidence_json, confidence, source, created_at, updated_at)
             VALUES ('lesson-acme-published', 'acme', 'web', 'acme-repository', 'dev-a', 'team', 'promoted', 'memory', $1, $2::jsonb, 0.9, 'published:lesson-acme-local', $3, $3)`,
            ['acme_retries: ACME-PUBLISHED: retries go through the acme queue', JSON.stringify({ key: 'acme_retries', value: 'ACME-PUBLISHED: retries go through the acme queue' }), now],
        );
        await db.end();

        m.rigour(acme, ['team', 'sync']); // acme's machine already pulled once (above): this sync receives the new one
        const [own] = await mcpCalls(m, acme, [['rigour_recall', {}]]);
        expect(own).toContain('ACME-PUBLISHED');
        for (const other of [globex, plain]) {
            const [recall] = await mcpCalls(m, other, [['rigour_recall', {}]]);
            expect(recall).not.toContain('ACME-');
            m.rigour(other, ['team', 'sync']);
        }
        const leaked = (dir: string) => (fs.existsSync(dir) ? (fs.readdirSync(dir, { recursive: true }) as string[]) : [])
            .map(f => path.join(dir, f)).filter(f => fs.statSync(f).isFile() && fs.readFileSync(f).includes('ACME-'));
        expect(leaked(m.at('homes', 'globex'))).toEqual([]);
        expect(leaked(path.join(m.home, '.rigour'))).toEqual([]);
        expect((await rows('globex')).filter(r => r.organization_id !== 'globex' || r.subject.includes('ACME-'))).toEqual([]);
    }, 120_000);
});
