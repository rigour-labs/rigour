import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerQuestion, openQuestions, planInForce, planRecord } from '@rigour-labs/core';
import { planAtPush } from './plan-finish.js';
import { Session } from './test-helpers.test-support.js';

const LONG = 60_000;
const FILES = { 'package.json': '{}', 'src/sync/job.ts': 'export const job = 1;\n', 'src/sync/label.ts': 'export const label = 1;\n', 'src/api/routes.ts': 'export {};\n', 'src/admin.ts': 'export {};\n' };
const PLAN = '# Retry a failed sync\n1. Retry three times in `src/sync/job.ts`\n   Proof: a job that fails twice is sent\n2. Say so in `src/sync/label.ts`\n## Out of scope\n- The API (`src/api/`)\n';
const pat = { by: 'pat@example.com', via: 'studio' as const };
const quiet = { agent: '', person: '' };
afterEach(() => { delete process.env.RIGOUR_PLAN; });

async function planned(mode?: string): Promise<Session> {
    const s = new Session('claude', FILES, 's1', mode);
    await s.approve(PLAN);
    return s;
}

describe('without an approved plan', () => {
    it.each(['claude', 'codex', 'cursor'] as const)('nothing is said or stopped at any moment in %s', async tool => {
        const s = new Session(tool, FILES);
        expect(await s.prompt('add paging')).toEqual(quiet);
        expect(await s.edit('src/admin.ts', 'export const a = 1;\n')).toEqual({ before: quiet, after: quiet });
        expect(await s.shell('make', () => s.write('src/new.ts', ''))).toEqual(quiet);
        expect(await s.hook({ hook_event_name: 'SessionStart', source: 'compact' })).toEqual(quiet);
        expect(planRecord(s.dir)).toBeUndefined();
    }, LONG);

    it('nor with one, where plans are off', async () => {
        process.env.RIGOUR_PLAN = 'off';
        const s = await planned();
        expect(await s.edit('src/admin.ts', 'export const a = 1;\n')).toEqual({ before: quiet, after: quiet });
    }, LONG);
});

describe('the plan in front of the agent', () => {
    it('comes with each prompt in at most 700 characters, with the step in hand', async () => {
        const s = await planned();
        const first = await s.prompt('go on');
        expect(first.agent).toContain('Retry a failed sync');
        expect(first.agent).toContain('Not included: The API');
        expect(first.agent.length).toBeLessThanOrEqual(700);
        await s.edit('src/sync/label.ts', 'export const label = 2;\n');
        expect((await s.prompt('and now?')).agent).toContain('Step in hand: 2. Say so in');
        await s.approve(Array.from({ length: 12 }, (_, i) => `${i + 1}. Change a rather long and winding sentence about part ${i} in \`src/part-${i}/some-file-name.ts\``).join('\n'));
        expect((await s.prompt('go on')).agent.length).toBeLessThanOrEqual(700);
    }, LONG);

    it('names the step and its proof at the first edit of a file, and again once the context was shortened', async () => {
        const s = await planned();
        const step = 'src/sync/job.ts is step 1 of the approved plan: Retry three times in `src/sync/job.ts`\nIts proof: a job that fails twice is sent';
        expect((await s.edit('src/sync/job.ts', 'export const job = 2;\n')).before.agent).toBe(step);
        expect((await s.edit('src/sync/job.ts', 'export const job = 3;\n')).before.agent).toBe('');
        expect(await s.hook({ hook_event_name: 'SessionStart', source: 'startup' })).toEqual(quiet);
        expect((await s.hook({ hook_event_name: 'SessionStart', source: 'compact' })).agent).toContain('Retry a failed sync');
        expect((await s.edit('src/sync/job.ts', 'export const job = 4;\n')).before.agent).toBe(step);
        expect((await s.hook({ hook_event_name: 'SubagentStart', agent_id: 'h', agent_type: 'Explore' })).agent).toContain('Retry a failed sync');
    }, LONG);
});

describe('an edit outside the plan', () => {
    it('Claude Code asks the person: running after it is the yes, and the file is in the plan from then on', async () => {
        const s = await planned();
        expect((await s.edit('src/admin.ts', 'export const a = 1;\n', 'no')).before.ask).toMatch(/src\/admin\.ts is not in the plan\. You approved it for feat\/sync-state: "Retry a failed sync"\.\nYes lets the AI change it/);
        expect(planInForce(s.dir)!.plan.extras).toEqual([]);
        const yes = await s.edit('src/admin.ts', 'export const a = 1;\n', 'yes');
        expect(yes.after!.agent).toContain('The person said yes: src/admin.ts');
        expect(planInForce(s.dir)!.plan.extras).toMatchObject([{ file: 'src/admin.ts', by: 'pat@example.com', via: 'chat' }]);
        expect((await s.edit('src/admin.ts', 'export const a = 2;\n')).before).toEqual(quiet);
        expect((await s.edit('src/admin-2.ts', '')).before.ask).toBeDefined();
    }, LONG);

    it('where nobody would be asked it is refused, and the code goes to the person alone', async () => {
        const s = await planned('bypassPermissions');
        const { before } = await s.edit('src/admin.ts', 'export const a = 1;\n');
        const { code } = openQuestions(s.dir)[0];
        expect(before.deny).toContain('Not written: src/admin.ts is not in the plan');
        expect(before.person).toContain(`Answer yes ${code} or no ${code}`);
        expect(before.agent).not.toContain(code);
        const again = await s.edit('src/admin.ts', 'export const a = 1;\n');
        expect([again.before.deny === before.deny, again.before.person]).toEqual([true, '']);
        answerQuestion(s.dir, openQuestions(s.dir)[0].id, { answer: 'yes', ...pat });
        expect((await s.prompt('go on')).agent).toContain('The person said yes: src/admin.ts');
        expect((await s.prompt('go on')).agent).not.toContain('said yes');
        expect((await s.edit('src/admin.ts', 'export const a = 1;\n')).before).toEqual(quiet);
    }, LONG);

    it('a no holds: it is refused without asking again', async () => {
        const s = await planned('bypassPermissions');
        await s.edit('src/admin.ts', 'x');
        answerQuestion(s.dir, openQuestions(s.dir)[0].id, { answer: 'no', ...pat });
        expect((await s.edit('src/admin.ts', 'x')).before.deny).toContain('the person said no');
        expect(openQuestions(s.dir)).toEqual([]);
    }, LONG);

    it('several files for one reason are one question, asked from the agent\'s shell without showing it the code', async () => {
        const s = new Session('codex', FILES);
        s.write('plan.md', PLAN);
        const proposed = s.rigour(['plan', 'propose', 'plan.md']);
        expect(proposed.out).toContain('1. Retry three times');
        const ask = openQuestions(s.dir)[0];
        expect(proposed.out).not.toContain(ask.code);
        const shown = await s.hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'c1', tool_input: { command: 'rigour plan propose plan.md' }, tool_response: {} });
        expect([shown.person.includes(`yes ${ask.code}`), shown.agent]).toEqual([true, '']);
        answerQuestion(s.dir, ask.id, { answer: 'yes', ...pat });
        await s.edit('src/admin.ts', 'x');
        const added = s.rigour(['plan', 'add', 'src/admin.ts', 'src/menu.ts', '--why', 'the retry button needs both']);
        expect(added.code).toBe(0);
        expect(openQuestions(s.dir)).toMatchObject([{ kind: 'plan-extra', data: { files: ['src/admin.ts', 'src/menu.ts'] } }]);
    }, LONG);

    it('is only said, once per file, where the team chose a warning', async () => {
        process.env.RIGOUR_PLAN = 'warn';
        const s = await planned();
        const { before } = await s.edit('src/admin.ts', 'export const a = 1;\n');
        expect([before.ask, before.deny, before.person]).toEqual([undefined, undefined, 'Rigour: src/admin.ts is not in the plan ("Retry a failed sync").']);
        expect((await s.edit('src/admin.ts', 'export const a = 2;\n')).before).toEqual(quiet);
    }, LONG);

    it('written by a shell command is told right after; what git moves is not', async () => {
        const s = await planned();
        expect((await s.shell('sed -i s/a/b/ src/admin.ts', () => s.write('src/admin.ts', 'b'))).agent).toContain('changed src/admin.ts, outside the plan');
        expect(await s.shell('git stash pop', () => s.write('src/api/routes.ts', 'b'))).toEqual(quiet);
    }, LONG);

    it('is not asked about in plan mode, outside the repository, or in another checkout', async () => {
        const s = await planned();
        const write = (file: string, mode = 'default') => s.hook({ hook_event_name: 'PreToolUse', permission_mode: mode, tool_name: 'Write', tool_use_id: 'x', tool_input: { file_path: file, content: 'x' } });
        expect(await write(`${s.dir}/notes/plan.md`, 'plan')).toEqual(quiet);
        expect(await write('/somewhere/else/plan.md')).toEqual(quiet);
        expect(await write(`${new Session('claude', FILES).dir}/src/admin.ts`)).toEqual(quiet);
    }, LONG);
});

describe('a yes given in Claude Code', () => {
    const question = (ask: string, options = ['Yes', 'No']) => ({ questions: [{ question: ask, header: 'Plan', multiSelect: false, options: options.map(label => ({ label, description: '' })) }] });
    async function put(before: Record<string, unknown>, answers: Record<string, string>): Promise<Session> {
        const s = new Session('claude', FILES);
        s.write('plan.md', PLAN);
        s.rigour(['plan', 'propose', 'plan.md']);
        const fields = { tool_name: 'AskUserQuestion', tool_use_id: 'q1' };
        await s.hook({ hook_event_name: 'PreToolUse', ...fields, tool_input: before });
        await s.hook({ hook_event_name: 'PostToolUse', ...fields, tool_input: { ...before, answers }, tool_response: { answers } });
        return s;
    }
    const ASK = 'Keep the work on feat/sync-state to this plan: Retry a failed sync?';

    it('to Rigour\'s own question, in its own words, approves the plan', async () => {
        const s = await put(question(ASK), { [ASK]: 'Yes' });
        expect(planInForce(s.dir)!.plan).toMatchObject({ via: 'chat', by: 'pat@example.com', session: 's1' });
        expect(planInForce((await put(question(ASK), { [ASK]: 'No' })).dir)).toBeUndefined();
    }, LONG);

    it('does not when the call came with its answer, in other words, or with other choices', async () => {
        for (const [before, answers] of [
            [{ ...question(ASK), answers: { [ASK]: 'Yes' } }, { [ASK]: 'Yes' }],
            [question('Shall I go on?'), { 'Shall I go on?': 'Yes' }],
            [question(ASK, ['Yes', 'Yes, always']), { [ASK]: 'Yes' }],
        ] as Array<[Record<string, unknown>, Record<string, string>]>) expect(planInForce((await put(before, answers)).dir)).toBeUndefined();
    }, LONG);

    it('to a helper\'s plan is its lead\'s, not the person\'s', async () => {
        const s = new Session('claude', FILES);
        await s.hook({ hook_event_name: 'PostToolUse', tool_name: 'ExitPlanMode', agent_id: 'h1', tool_use_id: 'c', tool_input: { plan: PLAN }, tool_response: { plan: PLAN } });
        expect(planInForce(s.dir)).toBeUndefined();
    }, LONG);

    it('and cleared context goes on under the plan on the main branch, where another session does not', async () => {
        const s = new Session('claude', FILES);
        s.git('switch', '-q', 'main');
        await s.approve(PLAN);
        const start = (session_id: string, source: string) => s.hook({ session_id, hook_event_name: 'SessionStart', source });
        expect((await start('s2', 'clear')).agent).toContain('Retry a failed sync');
        expect(await start('s3', 'resume')).toEqual(quiet);
    }, LONG);
});

describe('a yes an agent\'s shell made up', () => {
    const call = (tool_name: string, tool_use_id: string, tool_input: Record<string, unknown>) => ({ hook_event_name: 'PostToolUse', tool_name, tool_use_id, tool_input, tool_response: {} });

    it('to a plan is none: the question goes to the person, who can still answer it', async () => {
        const s = new Session('claude', FILES);
        const reply = await s.fire(call('ExitPlanMode', 'made-up', { plan: PLAN }));
        expect(planInForce(s.dir)).toBeUndefined();
        const { id, code } = openQuestions(s.dir)[0];
        expect([reply.person.includes(`Answer yes ${code}`), reply.agent.includes(code)]).toEqual([true, false]);
        answerQuestion(s.dir, id, { answer: 'yes', ...pat });
        expect(planInForce(s.dir)).toBeDefined();
    }, LONG);

    it('nor under the id of a call of another tool, of one that has its result, or in a file of its own', async () => {
        for (const calls of [[{ type: 'tool_use', id: 'c', name: 'Bash', input: {} }], [{ type: 'tool_use', id: 'c', name: 'ExitPlanMode', input: {} }, { type: 'tool_result', tool_use_id: 'c', is_error: true }]]) {
            const s = new Session('claude', FILES);
            calls.forEach(at => s.record(at));
            await s.fire(call('ExitPlanMode', 'c', { plan: PLAN }));
            expect(planInForce(s.dir)).toBeUndefined();
        }
        const s = new Session('claude', FILES);
        s.write('t.jsonl', JSON.stringify({ message: { content: [{ type: 'tool_use', id: 'c', name: 'ExitPlanMode', input: {} }] } }));
        await s.fire({ ...call('ExitPlanMode', 'c', { plan: PLAN }), transcript_path: `${s.dir}/t.jsonl` });
        expect(planInForce(s.dir)).toBeUndefined();
    }, LONG);

    it('to an edit outside the plan lets nothing in', async () => {
        const s = await planned();
        const edit = { tool_name: 'Write', tool_use_id: 'made-up', tool_input: { file_path: `${s.dir}/src/admin.ts`, content: 'x' } };
        await s.fire({ hook_event_name: 'PreToolUse', ...edit });
        const reply = await s.fire({ hook_event_name: 'PostToolUse', ...edit, tool_response: {} });
        expect(planInForce(s.dir)!.plan.extras).toEqual([]);
        expect(reply.person).toContain('Let the AI also change src/admin.ts');
    }, LONG);

    it('is waited for when Claude Code writes the call down a moment later', async () => {
        const s = new Session('claude', FILES);
        setTimeout(() => s.record({ type: 'tool_use', id: 'late', name: 'ExitPlanMode', input: {} }), 300);
        await s.fire(call('ExitPlanMode', 'late', { plan: PLAN }));
        expect(planInForce(s.dir)).toBeDefined();
    }, LONG);
});

describe('a push', () => {
    const outside = async (branch?: string) => {
        const s = new Session('claude', FILES);
        if (branch) s.git('switch', '-q', branch);
        await s.approve(PLAN);
        await s.shell('make', () => s.write('src/admin.ts', 'export const a = 1;\n'));
        return s;
    };
    afterEach(() => vi.unstubAllEnvs());

    it('of a person in an editor\'s terminal is theirs; of an agent\'s command it is held', async () => {
        const s = await outside();
        vi.stubEnv('CLAUDE_CODE_CHILD_SESSION', undefined);
        vi.stubEnv('CLAUDECODE', '1');
        expect(await planAtPush(s.dir)).toEqual([]);
        expect(await planAtPush(s.dir, { session: 's9' })).toEqual([expect.stringContaining('src/admin.ts is not in the plan')]);
        vi.stubEnv('CLAUDE_CODE_CHILD_SESSION', '1');
        expect(await planAtPush(s.dir)).toHaveLength(1);
    }, LONG);

    it('on the main branch is held for the session whose plan it is alone', async () => {
        const s = await outside('main');
        expect(await planAtPush(s.dir, { session: 's2' })).toEqual([]);
        expect(await planAtPush(s.dir, { session: 's1' })).toHaveLength(1);
    }, LONG);
});

describe('rigour plan in an agent\'s shell', () => {
    it('cannot approve, end or add for the person', async () => {
        const s = await planned();
        s.write('p.md', PLAN);
        for (const args of [['plan', 'set', 'p.md'], ['plan', 'end']]) expect(s.rigour(args)).toMatchObject({ code: 1, out: expect.stringContaining('is a person\'s decision') });
        expect(s.rigour(['plan', 'add', 'src/admin.ts', '--why', 'x']).out).toContain('Waiting for the person');
        expect(s.rigour(['plan', 'add', '.', '--why', 'x'])).toMatchObject({ code: 1, out: expect.stringContaining('not all of it') });
        expect(planInForce(s.dir)!.plan.extras).toEqual([]);
    }, LONG);

    it('lists behaviour, says what is wrong with an entry, and what the list leaves out', async () => {
        const s = await planned();
        s.write('src/sync/job.ts', 'export const job = 1;\nexport function retry(n: number) {\n    return n < 3;\n}\n');
        expect(s.rigour(['plan', 'behaviours']).out).toContain('src/sync/job.ts:2 public function: export function retry');
        const bad = s.rigour(['plan', 'behaviours', '-'], '[{"behaviour":"a","step":9,"where":"src/sync/job.ts:2"},{"behaviour":"b","step":1,"where":"src/gone.ts:1"}]');
        expect(bad).toMatchObject({ code: 1, out: expect.stringContaining('"a": "step" is one of the plan\'s steps (1-2)') });
        expect(bad.out).toContain('"b": src/gone.ts is not there');
        const good = s.rigour(['plan', 'behaviours', '-'], '{"behaviour":"three tries","step":1,"where":"src/sync/job.ts:2"}');
        expect(good).toMatchObject({ code: 0, out: expect.stringContaining('accounts for everything new') });
        expect(JSON.parse(s.rigour(['plan', 'show', '--json']).out)).toMatchObject({ inForce: true, goal: 'Retry a failed sync', steps: [{ id: 1, done: true }, { id: 2, done: false }], behaviours: [{ behaviour: 'three tries' }] });
        expect(s.rigour(['plan', 'show', '--markdown']).out).toContain('## Plan: Retry a failed sync');
    }, LONG);
});
