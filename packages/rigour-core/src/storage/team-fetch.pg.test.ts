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

    it('carries an approved correction into a fresh brief and rejects its repetition', async () => {
        const file = 'orders.ts';
        const rule = 'Never use `Math.round`. Use `roundCents(dollars)` to convert dollars to cents.';
        const first = machine('dev-a');
        const second = machine('dev-b');
        for (const repo of [first, second]) {
            const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args]);
            git('config', 'user.email', 'team@example.org');
            git('config', 'user.name', 'Test');
            fs.writeFileSync(path.join(repo, file), 'export const currency = "USD";\n');
            git('add', file);
            git('commit', '-qm', 'orders');
        }
        machine('dev-a');
        const { addCorrections, wordCorrection, wordingRequest } = await import('../review-learning/corrections.js');
        addCorrections(first, [{ file, diff: ['-return Math.round(dollars * 100);', '+return roundCents(dollars);'], writtenAt: new Date().toISOString() }]);
        const key = wordingRequest(first, 'first', true).match(/edit-[a-f0-9]+/)![0];
        const question = wordCorrection(first, key, rule)!;
        (await import('../person/answer.js')).answerQuestion(first, question.id, { answer: 'yes', via: 'terminal', by: 'team@example.org' });
        const { syncTeamOutbox } = await import('./team-store.js');
        expect((await syncTeamOutbox({ cwd: first })).decisions).toMatchObject({ sent: 1 });
        expect((await syncTeamOutbox({ cwd: first })).decisions).toMatchObject({ sent: 0 });
        expect(fs.existsSync(path.join(first, '.rigour/review-lessons.json'))).toBe(false);
        machine('dev-b');
        const { fetchTeamKnowledge } = await import('./team-fetch.js');
        const { buildBriefing } = await import('../brief/briefing.js');
        execFileSync('git', ['-C', second, 'rm', '--cached', file]);
        expect((await fetchTeamKnowledge(second)).error).toBeUndefined();
        const unrelated = buildBriefing(second, { files: ['other.ts'], goal: 'convert dollars to cents' });
        expect(unrelated.items.filter(i => i.kind === 'lesson')).toEqual([]);
        execFileSync('git', ['-C', second, 'add', file]);
        expect((await fetchTeamKnowledge(second)).error).toBeUndefined();
        const { patternsOf } = await import('../pattern-index/declarations.js');
        const { getDefaultIndexPath } = await import('../pattern-index/indexer.js');
        const helper = path.join(second, 'money.ts');
        const definition = 'export function roundCents(dollars: number): number { return Math.round(dollars * 100); }';
        fs.writeFileSync(helper, definition);
        const patterns = patternsOf(helper, definition, second);
        fs.mkdirSync(path.dirname(getDefaultIndexPath(second)), { recursive: true });
        fs.writeFileSync(getDefaultIndexPath(second), JSON.stringify({ version: '1.0.0', patterns, files: [] }));
        const brief = (goal: string) => buildBriefing(second, { files: [file], goal }).items;
        const money = brief('convert dollars to cents');
        expect(money.filter(i => i.kind === 'lesson')).toMatchObject([{ requirement: true, text: expect.stringContaining(rule) }]);
        expect(money.find(i => i.kind === 'code')?.text).toContain('roundCents(dollars: number): number` in money.ts:1');
        expect(brief('change customer address').filter(i => i.kind === 'lesson')).toEqual([]);
        const { reviewRules } = await import('../rules/rule-check.js');
        const config = (await import('../types/index.js')).ConfigSchema.parse({ version: 1 });
        const check = (body: string) => {
            fs.writeFileSync(path.join(second, file), 'export const currency = "USD";\n' + body + '\n');
            const diff = execFileSync('git', ['-C', second, 'diff', '--', file], { encoding: 'utf8' });
            return reviewRules({ cwd: second, config, files: [file], own: true, diff });
        };
        const wrap = (expr: string) => `import { roundCents } from './money';\nexport function invoiceCents(dollars: number) {\n  return ${expr};\n}`;
        for (const bad of ['Math.round(dollars * 100)', 'roundCents(dollars * 100)']) {
            expect((await check(wrap(bad))).failures).toMatchObject([{ files: [file], line: 4 }]);
        }
        expect(await check(wrap('roundCents(dollars)'))).toMatchObject({ failures: [], rules: [{ state: 'no-break-found' }] });
        expect(await check('export const customerAddress = "Main Street";')).toMatchObject({ failures: [], rules: [] });
    }, 60_000);
});
