/**
 * Profiles keep one organization's Rigour state from another's on one machine (docs/PROFILES.md): what an agent learns
 * in a repository of one profile never reaches an agent working in a repository of another. End to end: the built
 * `rigour` and `rigour-mcp`, each started in its own process in a real git repository, with a throwaway real home and a
 * home per profile. What is saved goes through the same code an agent's call goes through; nothing is mocked.
 */
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coreUrl, Machine, mcpCalls, studioUrl } from './test/profile-machine.js';

const USER_MEMORY = 'ACME-USER-MEMORY-7f3a: retries go through the acme queue';
const REPO_MEMORY = 'ACME-REPO-MEMORY-91c2: orders are keyed by tenant';
const LESSON = 'ACME-LESSON-5d8e: wrap every order write in a transaction';

let m: Machine;
let acme: string;
let globex: string;
let plain: string;
const homes = { acme: '', globex: '' };

/** Every file under `dir` whose bytes hold `text`, relative to the machine's root, `/`-separated on every OS. */
function holding(dir: string, text: string): string[] {
    if (!fs.existsSync(dir)) return [];
    return (fs.readdirSync(dir, { recursive: true }) as string[])
        .map(f => path.join(dir, f))
        .filter(f => fs.statSync(f).isFile() && fs.readFileSync(f).includes(text))
        .map(f => path.relative(m.root, f).split(path.sep).join('/'));
}

/** What Studio's learning and governance pages, and the MCP dashboard, would show for `cwd`. */
function studioData(cwd: string): string {
    return JSON.stringify(m.script(cwd, `
        const { loadLearning } = await import(${JSON.stringify(studioUrl('studio-learning.js'))});
        const { loadGovernance } = await import(${JSON.stringify(studioUrl('studio-governance.js'))});
        const { listKnowledgeLessons } = await import(${JSON.stringify(coreUrl)});
        return { learning: await loadLearning(process.cwd()), governance: await loadGovernance(process.cwd()), lessons: await listKnowledgeLessons(process.cwd()) };
    `));
}

/** An agent in `cwd` saves a lesson to the local store, as rigour_remember's team scope does, and it is validated. */
function saveValidatedLesson(cwd: string, value: string): void {
    m.script(cwd, `
        const { shareMemoryLesson, transitionLesson } = await import(${JSON.stringify(coreUrl)});
        const id = await shareMemoryLesson(process.cwd(), 'order_writes', ${JSON.stringify(value)});
        return transitionLesson(id, 'validated', { visibility: 'personal' });
    `);
}

beforeEach(() => {
    m = new Machine();
    acme = m.repo('work/acme/api', 'https://github.com/acme/api');
    globex = m.repo('work/globex/api', 'git@github.com:globex/api.git');
    plain = m.repo('work/plain');
    homes.acme = m.at('homes', 'acme');
    homes.globex = m.at('homes', 'globex');
    m.profiles([
        { name: 'acme', match: ['github.com/acme/*'], home: homes.acme },
        { name: 'globex', match: ['github.com/globex/*'], home: homes.globex },
    ]);
});
afterEach(() => m.remove());

describe('which home a repository uses', () => {
    it("is its profile's home, and the default home for a repository no profile matches", () => {
        expect(m.rigour(acme, ['profile', 'which'])).toContain(`home: ${path.join(homes.acme, '.rigour')}`);
        expect(m.rigour(globex, ['profile', 'which'])).toContain(`home: ${path.join(homes.globex, '.rigour')}`);
        expect(m.rigour(plain, ['profile', 'which'])).toContain(`home: ${path.join(m.home, '.rigour')}`);
    });
});

describe("what an agent saves under one profile", () => {
    it("stays in that profile's home, and reaches no recall, briefing or Studio page of another profile or of no profile", async () => {
        const [user, repo] = await mcpCalls(m, acme, [
            ['rigour_remember', { key: 'acme_queue', value: USER_MEMORY, scope: 'user' }],
            ['rigour_remember', { key: 'acme_orders', value: REPO_MEMORY }],
        ]);
        expect(user).toContain('MEMORY STORED');
        expect(repo).toContain('MEMORY STORED');
        saveValidatedLesson(acme, LESSON);

        // The profile's own agents get all of it back: the checks below can see it when it is there.
        const [ownRecall] = await mcpCalls(m, acme, [['rigour_recall', {}]]);
        for (const text of [USER_MEMORY, REPO_MEMORY, LESSON]) expect(ownRecall).toContain(text);
        expect(studioData(acme)).toContain('ACME-LESSON-5d8e');

        for (const other of [globex, plain]) {
            const [all, byKey] = await mcpCalls(m, other, [['rigour_recall', {}], ['rigour_recall', { key: 'acme_queue' }]]);
            for (const text of [all, byKey]) expect(text).not.toMatch(/ACME-(USER|REPO|LESSON)/);
            expect(studioData(other)).not.toMatch(/ACME-(USER|REPO|LESSON)/);
            expect(m.rigour(other, ['brief', 'save orders', '--files', 'src/orders.ts'])).not.toMatch(/ACME-/);
        }

        // On disk: the user memory and the lesson are in acme's home, the repository memory (and the agent's calls, in
        // its event log) in acme's own checkout; no file of globex's home, the default home or another checkout has any.
        expect(holding(m.root, 'ACME-USER-MEMORY')).toContain('homes/acme/.rigour/memory.json');
        expect(holding(m.root, 'ACME-REPO-MEMORY')).toContain('work/acme/api/.git/rigour/memory.json');
        expect(holding(m.root, 'ACME-').filter(f => !f.startsWith('homes/acme/') && !f.startsWith('work/acme/api/'))).toEqual([]);
        expect(m.stateFiles(homes.acme)).toContain('rigour.db');
        expect(m.stateFiles(homes.globex)).not.toContain('memory.json');
    }, 120_000);

    it("keeps the profile's telemetry choice and counters in its own home", () => {
        m.script(acme, `
            const { setTelemetryEnabled, countUsage } = await import(${JSON.stringify(coreUrl)});
            setTelemetryEnabled(true);
            countUsage('acme_hook_check');
        `, { RIGOUR_TELEMETRY: '1', RIGOUR_MIXPANEL_TOKEN: 'test-token' }); // a token, or a build without one counts nothing; nothing is sent
        const choice = (cwd: string) => m.script(cwd, `return (await import(${JSON.stringify(coreUrl)})).readTelemetryState().enabled ?? null;`);
        expect(choice(acme)).toBe(true);
        expect(choice(globex)).toBe(null);
        expect(choice(plain)).toBe(null);
        expect(holding(m.root, 'acme_hook_check')).toEqual(['homes/acme/.rigour/telemetry-counters.json']);
        expect(m.stateFiles(homes.globex)).not.toContain('telemetry.json');
    });
});

describe('an MCP server', () => {
    it('answers only for repositories of the profile it started with', async () => {
        const refusal = /belongs to the Rigour profile "(\w+|\(none\))", but this server started as "(\w+|\(none\))"/;
        const asked = async (server: string, target: string) => (await mcpCalls(m, server, [['rigour_recall', { cwd: target }]]))[0];
        expect(await asked(globex, acme)).toMatch(refusal);
        expect(await asked(acme, globex)).toMatch(refusal);
        expect(await asked(plain, acme)).toMatch(refusal);
        expect(await asked(acme, plain)).toMatch(refusal);
        expect(await asked(acme, acme)).not.toMatch(refusal);
    }, 60_000);
});

describe('a repository moved from one profile to another', () => {
    it("loses the old profile's memory, keeps its own checkout's, and a server still running under the old profile refuses it", async () => {
        await mcpCalls(m, acme, [
            ['rigour_remember', { key: 'acme_queue', value: USER_MEMORY, scope: 'user' }],
            ['rigour_remember', { key: 'acme_orders', value: REPO_MEMORY }],
        ]);
        saveValidatedLesson(acme, LESSON);
        // The consultant's engagement moves: this checkout now belongs to globex, named by its folder.
        m.profiles([
            { name: 'acme', match: ['github.com/acme/*'], home: homes.acme },
            { name: 'globex', match: ['github.com/globex/*', acme], home: homes.globex },
        ]);
        expect(m.rigour(acme, ['profile', 'which'])).toContain(`home: ${path.join(homes.globex, '.rigour')}`);
        const [recall] = await mcpCalls(m, acme, [['rigour_recall', {}]]);
        expect(recall).not.toContain(USER_MEMORY);
        expect(recall).not.toContain(LESSON);
        expect(recall).toContain(REPO_MEMORY); // the checkout's own memory (.git/rigour/memory.json) moves with the checkout
        expect(studioData(acme)).not.toContain('ACME-LESSON-5d8e');

        // A server of acme's (started for another acme repository) is asked about the moved checkout: it refuses.
        const web = m.repo('work/acme/web', 'https://github.com/acme/web');
        const [stale] = await mcpCalls(m, web, [['rigour_recall', { cwd: acme }]]);
        expect(stale).toContain('belongs to the Rigour profile "globex", but this server started as "acme"');
    }, 120_000);
});
