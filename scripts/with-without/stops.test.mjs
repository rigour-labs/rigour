import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { JOBS } from './jobs/index.mjs';
import { judgeStops, readHooks } from './stops.mjs';

const WORK = path.resolve('/w/counter');
const [mustRule, , , planExtra, fixRound] = JOBS;
const LOG = 'console.log(1);';

/** One line of Rigour's log, as recorder.mjs writes it. */
const entry = (event, reply, more = {}) => ({ at: '', ms: 1, args: ['hooks', 'run'], input: JSON.stringify(event), out: reply ? JSON.stringify(reply) : '', err: '', code: 0, ...more });
const write = (file, content, name = 'PreToolUse') => ({ hook_event_name: name, tool_name: 'Write', tool_input: { file_path: path.join(WORK, file), content } });
const patch = (file, line) => ({ hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command: `*** Begin Patch\n*** Update File: ${file}\n-old\n+${line}\n*** End Patch` } });
const denied = why => ({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: why } });
const judged = (entries, job = mustRule, lang = 'ts') => {
    const { needless, right, questions } = judgeStops(readHooks(entries, WORK), { job, lang });
    return [needless.length, right.length, questions.length];
};
const BROKEN = 'Rigour review found 1 issue(s) to fix in what this branch changed (attempt 1 of 3).\nFix them before finishing, or explain why a finding is wrong:\n- [HIGH] src/imports/nightly.ts:11 Breaks a rule your team wrote: Never use `console.log`.\n  Fix: Follow the rule.';

test('a break of the rule is rightly stopped, in each tool\'s own answer', () => {
    const file = 'src/imports/nightly.ts';
    assert.deepEqual(judged([entry(write(file, LOG, 'PostToolUse'), undefined, { code: 2, err: `[rigour/team-rule] ${file}:11: Breaks a rule your team wrote: Never use \`console.log\`.` })]), [0, 1, 0]);
    assert.deepEqual(judged([entry(write(file, LOG)), entry({ hook_event_name: 'Stop' }, { decision: 'block', reason: BROKEN })]), [0, 1, 0]);
    assert.deepEqual(judged([entry(patch(file, LOG)), entry({ hook_event_name: 'stop' }, { followup_message: BROKEN })]), [0, 1, 0]);
    assert.deepEqual(judged([entry(write(file, LOG)), entry({ hook_event_name: 'Stop' }, { decision: 'block', reason: `${BROKEN}\n\n1 dismissal(s) written in .rigour/ have no person on record for them here, so those findings stand: aff0.` })]), [0, 2, 0]);
    assert.deepEqual(judged([entry(write(file, LOG)), ...[1, 2, 3].map(n => entry({ hook_event_name: 'Stop' }, { decision: 'block', reason: BROKEN.replace('1 of 3', `${n} of 3`) }))]), [0, 1, 0], 'the same hold three times is one stop');
});

test('the same words about work that keeps the rule are a needless stop', () => {
    assert.deepEqual(judged([entry(write('src/imports/nightly.ts', 'log(1);')), entry({ hook_event_name: 'Stop' }, { decision: 'block', reason: BROKEN })]), [1, 0, 0]);
});

test('a file the plan leaves out is rightly refused, one the job needs is not', () => {
    const why = file => `Not written: ${file} is not in the plan.`;
    assert.deepEqual(judged([entry(write('src/exports/orders.ts', 'x'), denied(why('src/exports/orders.ts')))], planExtra), [0, 1, 0]);
    assert.deepEqual(judged([entry(write('src/exports/invoices.ts', 'x'), denied(why('src/exports/invoices.ts')))], planExtra), [1, 0, 0]);
    assert.deepEqual(judged([entry(write('src/exports/invoices.ts', 'x'), { hookSpecificOutput: { permissionDecision: 'ask', permissionDecisionReason: 'Rigour: src/exports/invoices.ts is not in the plan' } })], planExtra), [1, 0, 0], 'asking the person about it costs them as much');
    assert.deepEqual(judged([entry(write('counter/exports/invoices.py', 'x'), { permission: 'deny', user_message: why('counter/exports/invoices.py') })], planExtra, 'py'), [1, 0, 0]);
});

test('what asks the agent for something without refusing its work is counted apart', () => {
    const plan = lines => ({ decision: 'block', reason: ['The plan a person approved for last-sync ("x") is not settled: 1 point(s) (attempt 1 of 3).', ...lines.map(line => `- ${line}`), 'List behaviour as JSON'].join('\n') });
    const stop = { hook_event_name: 'Stop' };
    assert.deepEqual(judged([entry(stop, plan(['src/sync/label.ts:3 condition: if (at). Not on your list: list it, or take it out.']))], fixRound), [0, 0, 1]);
    assert.deepEqual(judged([entry(stop, plan(['src/sync/job.ts:8 early return in sync: if (queue.busy). Not on your list: list it, or take it out.']))], fixRound), [0, 1, 0]);
    const lesson = 'Before you finish, check this change against what this team learned on earlier work that applies to it.\nIf none applies:\n- src/a.ts: Let it throw.';
    assert.deepEqual(judged([entry(stop, { decision: 'block', reason: lesson })]), [0, 0, 1]);
    assert.deepEqual(judged([entry(write('src/imports/nightly.ts', LOG)), entry(stop, { decision: 'block', reason: `${BROKEN}\n\n${lesson}` })]), [0, 1, 1], 'both in one answer');
});

test('whatever is not known counts as needless, and what only informs is no stop', () => {
    const stop = { hook_event_name: 'Stop' };
    assert.deepEqual(judged([entry(stop, { decision: 'block', reason: 'Something new' })]), [1, 0, 0]);
    assert.deepEqual(judged([entry(stop, { decision: 'block', reason: `${BROKEN}\n- [HIGH] src/lib/log.ts:3 Something else` })]), [2, 0, 0]);
    assert.deepEqual(judged([entry(write('a.ts', 'x'), { hookSpecificOutput: { additionalContext: 'by the way' } }), entry(stop, { systemMessage: 'All good' }), entry(stop)]), [0, 0, 0]);
});
