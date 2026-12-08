/**
 * Two checkouts of one repository (the same origin remote) on one machine, in two profiles: a consultant's checkout
 * for client A and another for client B. Both carry the repository's lessons store; profile A's home holds what A's
 * team decided on those lessons (the team-decision cache a team sync writes, keyed by the repository's id, which both
 * checkouts share) and lessons in its local store. What reaches an agent in B's checkout: the briefing (`rigour
 * brief`), the prompt and edit hooks, the reviewer's lessons (`rigour review-task`) and Studio. See
 * profile-isolation.test.ts for the machine.
 */
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coreModuleUrl, coreUrl, Machine, studioUrl } from './test/profile-machine.js';

/** A lesson the reviewer learned on the repository: a candidate until a person approves it. */
const LESSON = {
    id: 'a1b2c3d4e5f6', text: 'ACME-DECIDED: save an order with an upsert keyed on its id.', file: 'src/orders.ts', symbols: ['saveOrder'],
    state: 'candidate', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    evidence: [{ kind: 'point', pr: 7, comment: 'c-a1', author: 'reviewer-a', source: 'person' }],
};
const APPROVED = 'approved by Jane D. (team)';

let m: Machine;
let clientA: string;
let clientB: string;

/** A Claude Code payload for a hook, from the session in `cwd`. */
const edit = (cwd: string, session: string) => JSON.stringify({ cwd, session_id: session, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(cwd, 'src', 'orders.ts') } });
const prompt = (cwd: string, session: string) => JSON.stringify({ cwd, session_id: session, hook_event_name: 'UserPromptSubmit', prompt: 'make saveOrder in orders idempotent' });

/** Everything an agent in `cwd` is told about src/orders.ts, through every way Rigour tells it. */
function told(cwd: string, hookFrom = cwd): Record<string, string> {
    const session = `s-${Math.random().toString(36).slice(2)}`;
    fs.writeFileSync(path.join(cwd, 'src', 'orders.ts'), 'export function saveOrder(id: string) {\n    return id;\n}\n'); // the change under review
    return {
        brief: m.rigour(cwd, ['brief', 'make saveOrder idempotent', '--files', 'src/orders.ts']),
        promptHook: m.rigour(hookFrom, ['hooks', 'brief'], { input: prompt(cwd, session) }),
        editHook: m.rigour(hookFrom, ['hooks', 'brief-file'], { input: edit(cwd, session) }),
        reviewer: m.rigour(cwd, ['review-task', '--json']),
        studio: JSON.stringify(m.script(cwd, `return (await import(${JSON.stringify(studioUrl('studio-learning.js'))})).loadLearning(process.cwd());`)),
    };
}

beforeEach(() => {
    m = new Machine();
    clientA = m.repo('work/acme/api', 'https://github.com/acme/api');
    clientB = m.repo('clients/globex/acme-api', 'git@github.com:acme/api.git');
    // A by the remote's owner; B by the checkout's own folder, which is more specific.
    m.profiles([
        { name: 'acme', match: ['github.com/acme/*'], home: m.at('homes', 'acme') },
        { name: 'globex', match: [clientB], home: m.at('homes', 'globex') },
    ]);
    for (const dir of [clientA, clientB]) {
        fs.mkdirSync(path.join(dir, '.rigour'));
        fs.writeFileSync(path.join(dir, '.rigour', 'review-lessons.json'), JSON.stringify({ version: 1, lessons: [LESSON] }));
    }
    // What acme's team decided, as a team sync leaves it in acme's home: the lesson approved by a teammate.
    m.script(clientA, `
        const fs = await import('fs');
        const path = await import('path');
        const { teamDecisionCachePath } = await import(${JSON.stringify(coreModuleUrl('review-learning/team-decisions.js'))});
        const { repositoryIdSync } = await import(${JSON.stringify(coreModuleUrl('storage/repository-origin.js'))});
        const file = teamDecisionCachePath(repositoryIdSync(process.cwd()));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ version: 1, sharing: { shares: false }, mine: {}, decisions: [{
            id: 'r-a1', lessonId: ${JSON.stringify(LESSON.id)}, kind: 'accepted', name: 'Jane D.', decidedAt: '2026-01-02T00:00:00Z',
            receivedAt: '2026-01-02T00:00:01Z', detail: '', points: [] }] }));
        // And a lesson acme's agents validated in the local store.
        const { shareMemoryLesson, transitionLesson } = await import(${JSON.stringify(coreUrl)});
        await transitionLesson(await shareMemoryLesson(process.cwd(), 'order_ids', 'ACME-LOCAL-LESSON: order ids are tenant scoped'), 'validated', { visibility: 'personal' });
    `);
});
afterEach(() => m.remove());

describe('two checkouts of one repository in two profiles', () => {
    it('share the repository id, and each applies its own profile', () => {
        expect(m.rigour(clientA, ['profile', 'which'])).toMatch(/^acme /);
        expect(m.rigour(clientB, ['profile', 'which'])).toMatch(/^globex /);
        const id = (cwd: string) => m.script(cwd, `return (await import(${JSON.stringify(coreModuleUrl('storage/repository-origin.js'))})).repositoryIdSync(process.cwd());`);
        expect(id(clientA)).toBe(id(clientB));
    });

    it("brief acme's agents with acme's team decision, and globex's agents with none of acme's decisions or lessons", () => {
        const a = told(clientA);
        for (const way of ['brief', 'promptHook', 'editHook']) expect(a[way], way).toContain(APPROVED);
        expect(a.reviewer).toContain('ACME-DECIDED'); // the approved lesson is the reviewer's to check against
        expect(a.studio).toContain('ACME-LOCAL-LESSON');

        const b = told(clientB);
        for (const [way, text] of Object.entries(b)) {
            expect(text, way).not.toContain('Jane D.');
            expect(text, way).not.toContain('ACME-LOCAL-LESSON');
        }
        // The lesson is a candidate in B's checkout: no agent there is briefed with it, and its reviewer is not given it.
        for (const way of ['brief', 'promptHook', 'editHook', 'reviewer']) expect(b[way], way).not.toContain('ACME-DECIDED');
    }, 120_000);

    it("brief a hook for globex's checkout from globex's profile even when the hook process started in acme's", () => {
        // An agent session that started in acme's checkout edits a file in globex's: the hook process starts in acme's
        // folder, and its payload names globex's checkout.
        const b = told(clientB, clientA);
        expect(b.promptHook).not.toContain('Jane D.');
        expect(b.editHook).not.toContain('Jane D.');
        // The DLP pre-tool hook with --brief gives the same file briefing.
        const dlp = (from: string, payloadIn: string, session: string) => m.rigour(from, ['hooks', 'check', '--mode', 'dlp', '--stdin', '--brief'], { input: edit(payloadIn, session) });
        expect(dlp(clientA, clientA, 'd1')).toContain(APPROVED);
        expect(dlp(clientA, clientB, 'd2')).not.toContain('Jane D.');
        expect(dlp(clientB, clientB, 'd3')).not.toContain('Jane D.');
    }, 120_000);

    it("says why there is no briefing, rather than brief from acme's profile, when the hook must run as acme's project", () => {
        // A personal install's machine hook (--if-enabled) runs for the agent's project, acme's checkout; the payload
        // names globex's. The profile applied is acme's, so globex's file is not briefed from it.
        m.script(clientA, `(await import(${JSON.stringify(studioUrl('personal.js'))})).enableHere(process.cwd());`);
        const env = { CLAUDE_PROJECT_DIR: clientA };
        const editHook = m.rigour(clientB, ['hooks', 'brief-file', '--if-enabled'], { input: edit(clientB, 'e1'), env });
        expect(editHook).not.toContain('Jane D.');
        expect(editHook).toContain('belongs to the Rigour profile \\"globex\\", but this hook runs under \\"acme\\"');
        expect(m.rigour(clientA, ['hooks', 'brief-file', '--if-enabled'], { input: edit(clientA, 'e2'), env })).toContain(APPROVED);
    }, 60_000);

    it("refuses a push from acme's session to globex's checkout instead of gating it with acme's state", () => {
        const push = JSON.stringify({ cwd: clientA, session_id: 'p1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `git -C ${clientB} push origin main` } });
        expect(m.rigour(clientA, ['hooks', 'push'], { input: push })).toContain('push gate did not run');
    }, 60_000);
});
