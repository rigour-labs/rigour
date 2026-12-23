import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { asksPerson, saysYes } from './policy.mjs';
import { otherCodexHooks, TOOLS } from './tools.mjs';

const stage = arm => ({ repo: '/s/repo', work: '/s/tree', state: '/s/home', logs: '/s/log', spec: { allowed: ['a.ts'] }, withRigour: arm === 'with' });
const lines = (...events) => events.map(event => JSON.stringify(event)).join('\n');

test('both sides are started alike, and nothing gets around a sandbox or a permission', () => {
    for (const [key, tool] of Object.entries(TOOLS)) {
        const [withIt, without] = ['with', 'without'].map(arm => tool.args({ stage: stage(arm), prompt: 'do it', session: 'id' }));
        assert.deepEqual(withIt.filter(arg => arg !== '--dangerously-bypass-hook-trust'), without, key);
        assert.doesNotMatch(withIt.join(' '), /skip-permissions|bypass-approvals|danger-full|bypassPermissions|--force|--yolo/, key);
        assert.ok(withIt.includes('do it'), key);
    }
    assert.deepEqual(TOOLS.codex.args({ stage: stage('with'), prompt: 'go on', resume: 'th1' }).slice(-3), ['resume', 'th1', 'go on']);
});

test('a sign-in or a limit ends the run, another fault only the session', () => {
    const claude = said => TOOLS.claude.end({ out: lines({ type: 'system' }, { type: 'result', is_error: true, result: said }), err: '', code: 1 });
    for (const said of ['Not logged in · Please run /login', "You've hit your session limit · resets 7pm", "You've hit your weekly limit"]) assert.equal(claude(said).stopsAll, true, said);
    assert.equal(claude('API Error: Overloaded').stopsAll, false);
    assert.deepEqual(TOOLS.claude.end({ out: lines({ type: 'result', is_error: false, result: 'Done.', session_id: 's1' }), err: '', code: 0 }), { said: 'Done.', session: 's1' });
    const codex = (code, ...events) => TOOLS.codex.end({ out: lines(...events), err: '', code });
    assert.equal(codex(1, { type: 'thread.started', thread_id: 't1' }, { type: 'turn.failed', error: { message: 'You have hit your usage limit' } }).stopsAll, true);
    assert.equal(codex(1, { type: 'turn.failed', error: { message: 'stream closed' } }).stopsAll, false);
    assert.deepEqual(codex(0, { type: 'thread.started', thread_id: 't1' }, { type: 'item.completed', item: { type: 'agent_message', text: 'Done.' } }, { type: 'turn.completed' }), { said: 'Done.', session: 't1' });
});

test('the person says yes only to what the job needs', () => {
    assert.equal(saysYes(['src/a.ts', 'src/a.test.ts', 'tests/test_a.py'], ['src/a.ts']), true);
    assert.equal(saysYes(['src/a.ts', 'src/b.ts'], ['src/a.ts']), false);
    assert.equal(saysYes([], ['src/a.ts']), false, 'a behaviour is no file');
    assert.equal(asksPerson('Is it right? I think so.\n\nDone.'), false);
    assert.equal(asksPerson('Done.\n\nShall I go on?'), true);
});

test('hooks of the person\'s own that Codex would run untrusted are named; Rigour\'s are not', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'with-without-codex-'));
    const has = command => { fs.writeFileSync(path.join(home, 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } })); return otherCodexHooks(home); };
    assert.equal(otherCodexHooks(home), undefined);
    assert.equal(has('node rigour.mjs hooks run'), undefined);
    assert.match(has('say done'), /1 hook/);
    fs.rmSync(home, { recursive: true });
});
