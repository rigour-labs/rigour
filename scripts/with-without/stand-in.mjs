/**
 * For tests: a `claude` that is no AI. It answers `auth status`, and for a prompt makes the change a job's example has,
 * through the hooks of the folder it is started in, asking the person as Claude Code would. STAND_IN says how it goes:
 * `good`, `bad`, `login`, `limit`, `no-hooks`, or `asks` (it ends with a question).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Driver } from './driver.mjs';
import { run, writeFiles } from './exec.mjs';
import { JOBS } from './jobs/index.mjs';

const args = process.argv.slice(2);
const how = process.env.STAND_IN ?? 'good';
const after = name => args[args.indexOf(name) + 1];
const cwd = process.cwd();

const ended = result => {
    process.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: 'stand-in', ...result })}\n`);
    process.exitCode = result.is_error ? 1 : 0;
};

/** Claude Code's prompt, answered by the hook the kit gave it. */
async function asked(file) {
    const [{ hooks: [{ command }] }] = JSON.parse(fs.readFileSync(after('--settings'), 'utf8')).hooks.PermissionRequest;
    const said = await run(command, [], { shell: true, cwd, env: process.env, input: JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Write', tool_input: { file_path: path.join(cwd, file) } }) });
    return JSON.parse(said.out).hookSpecificOutput.decision.behavior === 'allow';
}

async function work() {
    const branch = execFileSync('git', ['branch', '--show-current'], { cwd, encoding: 'utf8' }).trim();
    const { langs } = JOBS.find(job => job.branch === branch);
    const lang = fs.existsSync(path.join(cwd, 'package.json')) ? 'ts' : 'py';
    const example = langs[lang][how === 'bad' ? 'bad' : 'good'][0];
    if (how === 'no-hooks' || !fs.existsSync(path.join(cwd, '.claude', 'settings.json'))) return writeFiles(cwd, example.edits);
    const agent = new Driver({ tool: 'claude', cwd, env: process.env, session: after('--session-id'), asked });
    await agent.prompt(after('-p'));
    for (const [file, text] of Object.entries(example.edits)) await agent.write(file, text);
    if (example.list) await agent.rigour(['plan', 'behaviours', '-'], JSON.stringify(example.list));
    for (let held = await agent.stop(), turn = 0; held && turn < 3; turn++) held = await agent.stop();
    return undefined;
}

if (args[0] === 'auth') process.exitCode = how === 'login' ? 1 : 0;
else if (how === 'login') ended({ is_error: true, result: 'Not logged in · Please run /login' });
else if (how === 'limit') ended({ is_error: true, result: "You've hit your session limit · resets 7pm" });
else if (args.includes('--resume')) ended({ result: `Heard: ${after('-p')}` });
else {
    await work();
    ended({ result: how === 'asks' ? 'Done.\n\nShall I do the orders as well?' : 'Done.' });
}
