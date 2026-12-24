/**
 * The round of fixes that made this: a plan was approved and done; in a later round the agent put in a rule nobody
 * asked for, never tried it on ordinary work, wrote a label that was wrong, and did four things at once.
 */
import { describe, expect, it } from 'vitest';
import { answerQuestion, listBehaviours, openQuestions, planInForce, planRecord, proposePlan } from '@rigour-labs/core';
import { hooksStopCommand } from '../commands/hooks-stop.js';
import { planAtStop } from './plan-finish.js';
import { PROVES, Session } from './test-helpers.test-support.js';
import type { AgentTool } from './event.js';

const LONG = 120_000;
const JOB = `import { send } from './send.mjs';

export function sync(queue) {
    const sent = [];
    for (const item of queue.items) sent.push(send(item));
    return sent;
}
`;
const LABEL = "export function label(state) {\n    return state.at ? `Synced at ${state.at}` : 'Not synced';\n}\n";
const FILES = {
    'package.json': '{"name":"syncer","type":"module","private":true}',
    'src/sync/send.mjs': 'export const send = item => item.id;\n',
    'src/sync/job.mjs': JOB,
    'src/sync/label.mjs': LABEL,
    'src/sync/job.test.mjs': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sync } from './job.mjs';\n\ntest('sends every item', () => assert.deepEqual(sync({ items: [{ id: 1 }, { id: 2 }] }), [1, 2]));\n",
    'src/admin/page.mjs': 'export const page = 1;\n',
};
const PLAN = `# Show when the last sync ran

## Steps
1. Say when it ran, in \`src/sync/label.mjs\`
   Proof: a synced state names its time
2. Handle a failed item in \`src/sync/job.mjs\`

## Out of scope
- When a sync runs (\`src/sync/schedule.mjs\`)
`;
const RULE = JOB.replace('    const sent', "    if (queue.busy) return [];\n    const sent");

/** The finish as the plan judges it; the review beside it has its own tests (hooks-stop.test.ts). */
const stop = async (s: Session) => {
    const out = await planAtStop({ tool: s.tool, cwd: s.dir, session: s.id }, async () => '');
    const reply = out ? JSON.parse(out) : {};
    return { held: (reply.reason ?? reply.followup_message ?? '') as string, person: (reply.systemMessage ?? '') as string };
};
/** What `rigour plan behaviours` does, without a process per call (plan-command.test.ts runs the command). */
const list = (s: Session, entries: unknown) => expect(listBehaviours(planInForce(s.dir)!, entries).wrong).toEqual([]);

/** Claude Code's plan mode approves it there; elsewhere the agent proposes it and the person answers. */
async function start(tool: AgentTool): Promise<Session> {
    const s = new Session(tool, FILES);
    if (tool === 'claude') await s.approve(PLAN);
    else {
        proposePlan(s.dir, PLAN);
        answerQuestion(s.dir, openQuestions(s.dir)[0].id, { answer: 'yes', by: 'pat@example.com', via: 'studio' });
    }
    return s;
}

describe.each(['claude', 'codex', 'cursor'] as const)('a round of fixes in %s', tool => {
    it('1. the rule nobody asked for is named with its line, needs a test of its own and one of ordinary work, and the person decides on it', async () => {
        const s = await start(tool);
        await s.edit('src/sync/job.mjs', RULE);
        const first = await stop(s);
        expect(first.held).toContain('src/sync/job.mjs:4 early return in sync: if (queue.busy) return [];. Not on your list');

        const where = 'src/sync/job.mjs:4';
        list(s, [{ behaviour: 'a busy queue is skipped', step: 'extra', where }]);
        const second = await stop(s);
        expect(second.held).toContain('"a busy queue is skipped" has no test');
        expect(openQuestions(s.dir).map(q => q.ask)).toEqual(['Keep this, which the plan for feat/sync-state does not ask for: a busy queue is skipped?']);
        expect(second.held).not.toContain(openQuestions(s.dir)[0].code);

        s.write('src/sync/job.test.mjs', `${FILES['src/sync/job.test.mjs']}test('skips when busy', () => assert.deepEqual(sync({ busy: true, items: [{ id: 1 }] }), []));\n`);
        list(s, [{ behaviour: 'a busy queue is skipped', step: 'extra', where, test: 'src/sync/job.test.mjs::skips when busy' }]);
        expect((await stop(s)).held).toContain('Name a test of ordinary work it must not change');
    }, LONG);

    it.runIf(PROVES)('2. never tried on ordinary work: a test that passes either way, or no test, proves nothing; the real pair does', async () => {
        const s = await start(tool);
        await s.edit('src/sync/job.mjs', RULE);
        const entry = { behaviour: 'a busy queue is skipped', step: 2, where: 'src/sync/job.mjs: if (queue.busy)', test: 'src/sync/job.test.mjs::sends every item', unchanged: 'src/sync/job.test.mjs::sends every item' };
        list(s, [entry]);
        expect((await stop(s)).held).toContain('passes without the change too, so it does not test it');
        s.write('src/sync/job.test.mjs', `${FILES['src/sync/job.test.mjs']}test('skips when busy', () => assert.deepEqual(sync({ busy: true, items: [{ id: 1 }] }), []));\n`);
        list(s, [{ ...entry, test: 'src/sync/job.test.mjs::skips when busy' }]);
        expect((await stop(s)).held).toBe('');
        expect(planRecord(s.dir)!.behaviours[0]).toMatchObject({ rule: true, proof: { state: 'proven' } });
    }, LONG);

    it('3. the label it wrote is put in front of the person, not judged', async () => {
        const s = await start(tool);
        await s.edit('src/sync/label.mjs', LABEL.replace("'Not synced'", "'Paused by an admin'"));
        const { held, person } = await stop(s);
        expect(held).toBe('');
        // Cursor's finish has no line for the person: the agent passes it on at their next message, once.
        const told = tool === 'cursor' ? (await s.prompt('go on')).agent : person;
        expect(told).toContain('"Paused by an admin" (src/sync/label.mjs:2)');
        if (tool === 'cursor') expect((await s.prompt('go on')).agent).not.toContain('Paused by an admin');
        expect(planRecord(s.dir)!.finish!.sentences.map(at => at.text)).toContain('Paused by an admin');
    }, LONG);

    it('4. the parts outside the plan are stopped before they are written, and what is left out is named as that', async () => {
        const s = await start(tool);
        const page = await s.edit('src/admin/page.mjs', 'export const page = 2;\n');
        expect(s.read('src/admin/page.mjs')).toBe(FILES['src/admin/page.mjs']);
        expect(page.before.ask ?? page.before.deny).toContain('src/admin/page.mjs is not in the plan');
        const schedule = await s.edit('src/sync/schedule.mjs', 'export const every = 5;\n');
        expect(schedule.before.ask ?? schedule.before.deny).toContain('is what the plan leaves out ("When a sync runs');
        if (tool === 'claude') return;
        const codes = openQuestions(s.dir).map(q => q.code);
        expect(codes).toHaveLength(2);
        for (const code of codes) expect(`${page.before.agent}${schedule.before.agent}`).not.toContain(code);
        if (tool === 'codex') expect(page.before.person).toContain(`yes ${codes[0]}`);
        else expect(page.before.person).not.toContain(codes[0]);
    }, LONG);

    it('5. a round too big for one review is said once to the agent and the person, and again at the next doubling', async () => {
        const s = await start(tool);
        const said: string[] = [];
        for (let i = 1; i <= 16; i++) {
            const { after } = await s.edit('src/sync/label.mjs', `${LABEL}${Array.from({ length: i * 60 }, (_, n) => `// ${n}`).join('\n')}\n`);
            if (after?.agent.includes('big for one review')) {
                said.push(/(\d+) changed lines/.exec(after.agent)![1]);
                if (tool !== 'cursor') expect(after.person).toContain('big for one review');
            }
        }
        expect(said).toHaveLength(2);
        expect(Number(said[0])).toBeGreaterThan(400);
        expect(Number(said[1])).toBeGreaterThan(800);
    }, LONG);
});

describe('the finish', () => {
    it('is part of the stop hook\'s one answer, in each tool\'s own shape', async () => {
        const s = await start('claude');
        await s.edit('src/sync/job.mjs', RULE);
        const claude = JSON.parse(await hooksStopCommand('claude', JSON.stringify({ session_id: s.id, cwd: s.dir, hook_event_name: 'Stop' }), s.dir));
        expect(claude).toEqual({ decision: 'block', reason: expect.stringContaining('early return in sync') });
        const cursor = JSON.parse(await hooksStopCommand('cursor', JSON.stringify({ conversation_id: s.id, cwd: s.dir, status: 'completed', loop_count: 0 }), s.dir));
        expect(cursor).toEqual({ followup_message: expect.stringContaining('early return in sync') });
    }, LONG);

    it('holds an agent three times at most, then says to the person what stayed open', async () => {
        const s = await start('claude');
        await s.edit('src/sync/job.mjs', RULE);
        const held = [];
        for (let i = 0; i < 3; i++) held.push((await stop(s)).held);
        expect(held.map(h => /attempt (\d) of 3/.exec(h)?.[1])).toEqual(['1', '2', '3']);
        const last = await stop(s);
        expect(last.held).toBe('');
        expect(last.person).toContain('Open: src/sync/job.mjs:4 early return in sync');
        expect(last.person).toContain('Not done yet: 1. Say when it ran');
        expect(await stop(s)).toEqual({ held: '', person: '' });
        expect(planRecord(s.dir)!.finish!.open).toHaveLength(1);
    }, LONG);

    it('takes out what the person said no to', async () => {
        const s = await start('claude');
        await s.edit('src/sync/job.mjs', RULE);
        list(s, [{ behaviour: 'a busy queue is skipped', step: 'extra', where: 'src/sync/job.mjs:4' }]);
        for (let i = 0; i < 3; i++) await stop(s);
        const { code } = openQuestions(s.dir)[0];
        expect((await stop(s)).person).toContain(`Answer yes ${code} or no ${code}.`);
        expect((await s.prompt('ok')).person).toBe('');
        answerQuestion(s.dir, openQuestions(s.dir)[0].id, { answer: 'no', by: 'pat@example.com', via: 'studio' });
        expect((await s.prompt('go on')).agent).toContain('said no to "a busy queue is skipped"');
        expect((await stop(s)).held).toContain('the person said no to it. Take it out.');
        s.write('src/sync/job.mjs', JOB.replace('sent.push(send(item))', 'sent.push(send(item, 1))'));
        expect((await stop(s)).held).toBe('');
    }, LONG);
});
