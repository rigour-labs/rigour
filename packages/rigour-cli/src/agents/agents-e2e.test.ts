/** Claude Code, Codex and Cursor, each through the hooks `rigour setup` installs for it: the built CLI, its launcher and its own payloads. */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { beforeAll, describe, expect, it } from 'vitest';
import { approvePlan, askPerson, decisionOn, endPlan, openQuestions } from '@rigour-labs/core';
import { added, AgentMachine, EVENTS } from '../test/agent-payloads.js';
import type { AgentTool } from './event.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist/bin.js');
const TOOLS: AgentTool[] = ['claude', 'codex', 'cursor'];
/** Built at run time: no credential-shaped literal in the source. */
const AWS_KEY = ['AKIA', 'Z9Y8X7W6V5U4T3Q2'].join('');
const LOCK = 'must take `withLock()`';
const CENTS = 'must be integer cents';

let machine: AgentMachine;
let setupSaid: string;

beforeAll(() => {
    machine = new AgentMachine(BIN);
    machine.write('AGENTS.md', '- Every job in `src/jobs/` must take `withLock()` before its first read.\n');
    machine.write('services/billing/AGENTS.md', '- Every amount in `services/billing/` must be integer cents via `toCents()`; never a float.\n');
    machine.write('src/jobs/email.ts', 'export async function emailJob() {}\n');
    machine.write('services/billing/charge.ts', 'export const charge = 1;\n');
    machine.git('add', '-A');
    machine.git('commit', '-qm', 'feat: jobs and billing');
    const setup = machine.rigour('setup', '--no-semantic');
    setupSaid = setup.stdout + setup.stderr;
    expect(setup.status, setupSaid).toBe(0);
}, 180_000);

const slow = { timeout: 120_000 };

describe('setup', () => {
    it('installs for each agent on the machine, and says that Codex waits for the person\'s trust', () => {
        expect(setupSaid).toContain('Claude Code, Cursor, Codex');
        expect(setupSaid).toContain('type /hooks');
        expect(fs.readFileSync(path.join(machine.home, '.codex/config.toml'), 'utf8')).toMatch(/^# Rigour.*\n\[mcp_servers\.rigour\]\ncommand = "/);
        // Codex trusts a hook by its text: no version in it, and one text for every moment.
        const commands = new Set(Object.values(machine.config('codex').hooks).flat().flatMap(group => group.hooks.map((hook: { command: string }) => hook.command)));
        expect(commands.size).toBe(1);
        expect([...commands][0]).not.toMatch(/\d+\.\d+\.\d+/);
    });
});

describe.each(TOOLS)('%s', tool => {
    const events = EVENTS[tool];
    const said = (session: string, text: string) => added(machine.fire(tool, session, events.prompt(text)).replies);

    it('is briefed for each task of a session, and for nothing in between', slow, () => {
        const session = `${tool}-tasks`;
        expect(said(session, 'make the email jobs retry with backoff')).toContain(LOCK);
        expect(said(session, 'fix the tests')).toBe('');
        const second = said(session, 'Next task: add euro support to the billing charges');
        expect(second).toContain(CENTS);
        expect(second).not.toContain(LOCK); // told before
        expect(said(session, 'why?')).toBe('');
    });

    it('is briefed again once its context was shortened', slow, () => {
        const session = `${tool}-shortened`;
        said(session, 'make the email jobs retry with backoff');
        if (tool === 'cursor') {
            const compacting = machine.fire(tool, session, { hook_event_name: 'preCompact', trigger: 'auto', context_usage_percent: 85, context_tokens: 120_000, context_window_size: 128_000, message_count: 45, messages_to_compact: 30, is_first_compaction: true });
            expect(compacting.replies).toEqual([]); // it hears nothing at that moment
            expect(said(session, 'continue')).toContain(LOCK);
        } else expect(added(machine.fire(tool, session, { hook_event_name: 'SessionStart', source: 'compact' }).replies)).toContain(LOCK);
        expect(said(session, 'continue')).toBe('');
    });

    it('hears the team\'s word on a file before its first edit, and never writes a real secret', slow, () => {
        const session = `${tool}-edit`;
        const file = path.join(machine.repo, 'src/jobs/sms.ts');
        expect(added(machine.fire(tool, session, events.before(file, 'export async function smsJob() {}')).replies)).toContain(LOCK);
        expect(added(machine.fire(tool, session, events.before(file, 'export async function smsJob() {}')).replies)).toBe('');
        const refused = machine.fire(tool, session, events.before(path.join(machine.repo, 'src/jobs/push.ts'), `const key = "${AWS_KEY}";`)).replies;
        const why = refused.map(reply => reply.hookSpecificOutput?.permissionDecision === 'deny' ? reply.hookSpecificOutput.permissionDecisionReason : reply.permission === 'deny' ? reply.user_message : '').join('');
        expect(why).toContain('real secret');
    });

    it('is told what is wrong with an edit, and held at the finish until it is fixed', slow, () => {
        const session = `${tool}-held`;
        const text = `export const deployKey = "${AWS_KEY}";\n`;
        const file = machine.write(`src/${tool}-deploy.ts`, text);
        try {
            const after = machine.fire(tool, session, events.after(file, text));
            const heard = tool === 'claude' ? after.stderr : JSON.stringify(after.replies);
            expect(heard).toContain(`src/${tool}-deploy.ts`);
            if (tool === 'claude') expect(after.exits).toContain(2);
            if (tool === 'codex') expect(after).toMatchObject({ exits: [0], replies: [{ decision: 'block' }] });
            const [stop] = machine.fire(tool, session, events.stop()).replies;
            expect(tool === 'cursor' ? stop.followup_message : stop.decision === 'block' && stop.reason).toContain(`src/${tool}-deploy.ts`);
        } finally {
            fs.rmSync(file);
        }
    });

    it('brings one question to the person, and carries out the answer they type', slow, () => {
        const session = `${tool}-asks`;
        const { code } = askPerson(machine.repo, { kind: 'lesson', key: tool, ask: `Always page with a cursor in ${tool}?`, evidence: ['src/list.ts: you changed offset to cursor'] })!;
        const at = tool === 'cursor' ? events.prompt('make the email jobs retry') : events.stop();
        const { replies } = machine.fire(tool, session, at);
        expect(JSON.stringify(replies)).toContain(`Always page with a cursor in ${tool}?`);
        expect(added(replies)).not.toContain(code); // the agent never reads what answers for the person
        if (tool === 'cursor') expect(JSON.stringify(replies)).not.toContain(code);
        else expect(replies[0].systemMessage).toContain(`yes ${code}`);
        expect(JSON.stringify(machine.fire(tool, session, at).replies)).not.toContain('Always page'); // once in a session
        expect(said(session, `yes ${code} everywhere`)).toContain('yes (everywhere)');
        expect(decisionOn(machine.repo, 'lesson', tool)).toMatchObject({ answer: 'yes', by: 'pat@example.com', via: 'chat', note: 'everywhere' });
        expect(openQuestions(machine.repo).some(question => question.code === code)).toBe(false);
    });
});

describe('an approved plan, through the installed hooks', () => {
    const PLAN = '# Retry the email jobs\n\n1. Retry with backoff in `src/jobs/email.ts`.\n';
    const other = 'services/billing/charge.ts';

    it('Claude Code: approved in plan mode, an edit outside it asks the person, and a shell command that wrote outside it is told', slow, () => {
        const session = 'claude-plan';
        const transcript = path.join(process.env.CLAUDE_CONFIG_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), 'claude-home-')), 'projects', 'app', `${session}.jsonl`);
        fs.mkdirSync(path.dirname(transcript), { recursive: true });
        fs.writeFileSync(transcript, `${JSON.stringify({ message: { content: [{ type: 'tool_use', id: 'plan_1', name: 'ExitPlanMode', input: {} }] } })}\n`);
        const approved = machine.fire('claude', session, { hook_event_name: 'PostToolUse', tool_name: 'ExitPlanMode', tool_use_id: 'plan_1', transcript_path: transcript, tool_input: { plan: PLAN }, tool_response: { plan: PLAN, filePath: '/plans/p.md' } });
        expect(JSON.stringify(approved.replies)).toContain('Rigour keeps the work');
        const { replies } = machine.fire('claude', session, { ...EVENTS.claude.before(path.join(machine.repo, other), 'export const charge = 2;'), permission_mode: 'default' });
        expect(replies.map(r => r.hookSpecificOutput?.permissionDecision)).toEqual(['ask']);
        expect(replies[0].hookSpecificOutput.permissionDecisionReason).toContain(`${other} is not in the plan`);
        const shell = { tool_name: 'Bash', tool_use_id: 'shell_1', tool_input: { command: 'node scripts/gen.js' } };
        machine.fire('claude', session, { hook_event_name: 'PreToolUse', ...shell });
        const file = machine.write('src/generated.ts', 'export const g = 1;\n');
        expect(added(machine.fire('claude', session, { hook_event_name: 'PostToolUse', ...shell, tool_response: { stdout: '' } }).replies)).toContain('src/generated.ts, outside the plan');
        fs.rmSync(file);
        // A command that failed, and one that deletes, are told of as well.
        const gone = path.join(machine.repo, other);
        const text = fs.readFileSync(gone, 'utf8');
        const rm = { tool_name: 'Bash', tool_use_id: 'shell_2', tool_input: { command: `rm ${other} && false` } };
        machine.fire('claude', session, { hook_event_name: 'PreToolUse', ...rm });
        fs.rmSync(gone);
        try {
            expect(added(machine.fire('claude', session, { hook_event_name: 'PostToolUseFailure', ...rm, error: 'Exit code 1' }).replies)).toContain(`${other}, outside the plan`);
        } finally {
            fs.writeFileSync(gone, text);
        }
    });

    it.each(['codex', 'cursor'] as const)('%s: an edit outside it is refused, with the way to ask', slow, tool => {
        const { here } = approvePlan(machine.repo, PLAN, { by: 'pat@example.com', via: 'terminal' })!;
        try {
            const inside = machine.fire(tool, `${tool}-plan`, EVENTS[tool].before(path.join(machine.repo, 'src/jobs/email.ts'), 'export const x = 1;')).replies;
            expect(added(inside)).toContain('step 1');
            const outside = JSON.stringify(machine.fire(tool, `${tool}-plan`, EVENTS[tool].before(path.join(machine.repo, other), 'export const charge = 2;')).replies);
            expect(outside).toContain('deny');
            expect(outside).toContain(`${other} is not in the plan`);
            const deletion = { hook_event_name: 'preToolUse', tool_name: 'Delete', tool_use_id: 'd1', tool_input: { path: path.join(machine.repo, other) }, cwd: machine.repo };
            if (tool === 'cursor') expect(JSON.stringify(machine.fire(tool, `${tool}-plan`, deletion).replies)).toContain(`${other} is not in the plan`);
        } finally {
            endPlan(here, 'the test is over');
        }
    });
});

describe('what only some of them have', () => {
    it.each(['claude', 'codex'] as const)('a subagent of %s starts with the rules that stop the work, in short', slow, tool => {
        const session = `${tool}-helper`;
        machine.fire(tool, session, EVENTS[tool].prompt('make the email jobs retry with backoff'));
        const text = added(machine.fire(tool, session, { hook_event_name: 'SubagentStart', agent_id: 'agent-1', agent_type: 'worker' }).replies);
        expect(text).toContain(LOCK);
        expect(text.length).toBeLessThan(1000);
    });

    it('every file of a Codex patch is briefed and checked, and what its shell wrote is checked', slow, () => {
        const session = 'codex-patch';
        const files = ['src/jobs/email.ts', 'services/billing/charge.ts'];
        const command = `*** Begin Patch\n${files.map(file => `*** Update File: ${file}\n@@\n+const later = 1;`).join('\n')}\n*** End Patch`;
        const before = added(machine.fire('codex', session, { hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_use_id: 'call_2', tool_input: { command } }).replies);
        expect(before).toContain(LOCK);
        expect(before).toContain(CENTS);
        const shell = { tool_name: 'Bash', tool_use_id: 'call_3', tool_input: { command: 'cat > src/jobs/fax.ts' } };
        expect(added(machine.fire('codex', session, { hook_event_name: 'PreToolUse', ...shell }).replies)).toContain('before you edit src/jobs/fax.ts');
        const file = machine.write('src/jobs/fax.ts', `export const key = "${AWS_KEY}";\n`);
        const after = machine.fire('codex', session, { hook_event_name: 'PostToolUse', ...shell, tool_response: '' }).replies;
        fs.rmSync(file);
        expect(after).toMatchObject([{ decision: 'block', reason: expect.stringContaining('src/jobs/fax.ts') }]);
    });

    it('Cursor running Claude Code\'s hooks too hears everything once, and is not left alone without its own', slow, () => {
        const inCursor = (session: string) => machine.fire('claude', session, { ...EVENTS.claude.prompt('make the email jobs retry with backoff') }, 'cursor').replies;
        expect(inCursor('double')).toEqual([]);
        const own = path.join(machine.home, '.cursor/hooks.json');
        const text = fs.readFileSync(own, 'utf8');
        fs.writeFileSync(own, '{"version":1,"hooks":{}}');
        try {
            expect(added(inCursor('alone'))).toContain(LOCK);
        } finally {
            fs.writeFileSync(own, text);
        }
    });

    it('Rigour\'s own reviewer, an agent that may load the person\'s hooks, is briefed and held by none', slow, () => {
        expect(machine.fire('codex', 'judge', EVENTS.codex.prompt('make the email jobs retry with backoff'), 'codex', { RIGOUR_JUDGE: '1' }).replies).toEqual([]);
    });

    it('doctor tells a Codex whose hooks ran from one whose hooks never did', slow, () => {
        expect(machine.rigour('doctor').stdout).toMatch(/Codex runs Rigour's hooks: .*the briefing last ran/);
    });
});
