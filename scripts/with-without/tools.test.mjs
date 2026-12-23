import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inTheWay } from './in-the-way.mjs';
import { asksPerson, saysYes } from './policy.mjs';
import { TOOLS } from './tools.mjs';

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

test('what of the person\'s own setup would spoil the test is named, and only for the tools and sides it spoils', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'with-without-home-'));
    const all = { tools: ['claude', 'codex', 'cursor'], arms: ['with', 'without'] };
    const put = (file, value) => { fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true }); fs.writeFileSync(path.join(home, file), JSON.stringify(value)); };
    const hook = command => ({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } });
    const found = asked => inTheWay({ ...all, ...asked }, home, undefined);
    assert.deepEqual(found(), []);
    put('.codex/hooks.json', hook('node rigour.mjs hooks run'));
    put('.cursor/mcp.json', { mcpServers: { github: {} } });
    assert.deepEqual(found(), []);
    put('.codex/hooks.json', hook('say done'));
    put('.cursor/mcp.json', { mcpServers: { rigour: {} } });
    assert.equal(found().length, 2);
    assert.match(found({ tools: ['codex'] })[0], /1 hook\(s\) that are not Rigour's/);
    assert.deepEqual(found({ tools: ['codex'], arms: ['without'] }), []);
    assert.match(found({ tools: ['cursor'], arms: ['without'] })[0], /none would be without Rigour/);
    assert.deepEqual(found({ tools: ['claude'] }), []);
    fs.rmSync(home, { recursive: true });
});

test('a dry run says all 84 sessions and does nothing; a wrong option is said in words', () => {
    const results = path.join(os.tmpdir(), `with-without-none-${process.pid}`);
    const kit = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('./run.mjs', import.meta.url)), '--results', results, ...args], { encoding: 'utf8' });
    const { stdout, status } = kit('--dry-run');
    assert.equal(status, 0);
    assert.match(stdout, /^84 of 84 sessions to do/);
    assert.equal(stdout.split('\n').filter(line => /^(?:claude|codex|cursor)\/\d-/.test(line)).length, 84);
    assert.ok(stdout.indexOf('cursor/1-') > stdout.indexOf('codex/7-'), 'the tool that needs the person comes last');
    assert.match(kit('--dry-run', '--tool', 'codex', '--job', '4', '--only', 'with', '--max-sessions', '1').stdout, /^1 of 2 sessions/);
    for (const [args, said] of [[['--tool', 'gemini'], /gemini is no tool: claude, codex, cursor/], [['--job', '8'], /8 is no job/], [['--minutes', '0'], /above 0/], [['--model', 'x'], /needs one --tool/], [[], /--rigour is missing/], [['--nonsense'], /nonsense/]]) {
        const wrong = kit(...args);
        assert.equal(wrong.status, 1);
        assert.match(wrong.stderr, said);
        assert.doesNotMatch(wrong.stderr, /\n\s+at /, 'no stack trace');
    }
    assert.equal(fs.existsSync(results), false);
});
