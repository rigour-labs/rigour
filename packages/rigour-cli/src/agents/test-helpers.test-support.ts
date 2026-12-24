/** Drives the plan's parts as each agent's hooks do: the payloads are in the shapes the tools document. */
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { recordToolStart } from '../commands/shell-writes.js';
import { readAgentEvent, type AgentTool } from './event.js';
import { atMoment } from './moments.js';
import { PLAN_PARTS } from './plan-parts.js';
import { replyTo } from './say.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist/bin.js');

/** Whether a plan's proof tests are run at the finish here: nothing on Windows can confine them. */
export const PROVES = process.platform !== 'win32';

// Linux without bubblewrap runs none either: a stand-in that only starts the command serves these tests.
if (process.platform === 'linux') {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-bwrap-'));
    fs.writeFileSync(path.join(bin, 'bwrap'), '#!/bin/sh\nwhile :; do case "$1" in --bind|--ro-bind) shift 3;; --dev|--proc|--tmpfs) shift 2;; --*) shift;; *) exec "$@";; esac; done\n', { mode: 0o755 });
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ''}`;
}

/** What a hook answered, whichever tool's words it used. */
export interface Reply { ask?: string; deny?: string; agent: string; person: string }

let calls = 0;

export class Session {
    readonly dir: string;
    constructor(readonly tool: AgentTool, files: Record<string, string>, readonly id = 's1', private readonly mode = 'default') {
        this.dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-story-')));
        this.git('init', '-q', '-b', 'main');
        this.git('config', 'user.email', 'pat@example.com');
        this.git('config', 'user.name', 'Pat');
        this.git('config', 'commit.gpgsign', 'false');
        for (const [file, text] of Object.entries(files)) this.write(file, text);
        this.git('add', '-A');
        this.git('commit', '-q', '-m', 'init');
        this.git('switch', '-q', '-c', 'feat/sync-state');
    }

    git(...args: string[]): string {
        return execFileSync('git', args, { cwd: this.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    }

    write(file: string, text: string): void {
        fs.mkdirSync(path.dirname(path.join(this.dir, file)), { recursive: true });
        fs.writeFileSync(path.join(this.dir, file), text);
    }

    read(file: string): string {
        return fs.readFileSync(path.join(this.dir, file), 'utf8');
    }

    private common(): Record<string, unknown> {
        return this.tool === 'cursor'
            ? { conversation_id: this.id, generation_id: 'g', cursor_version: '3.24.9', workspace_roots: [this.dir], transcript_path: null }
            : { session_id: this.id, cwd: this.dir, permission_mode: this.mode, transcript_path: this.tool === 'claude' ? this.transcript() : '/t.jsonl', ...(this.tool === 'codex' ? { turn_id: 't', model: 'm' } : {}) };
    }

    /** Where Claude Code would keep this session's transcript, in a home of the tests' own. */
    private transcript(): string {
        const home = process.env.CLAUDE_CONFIG_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), 'claude-home-'));
        return path.join(home, 'projects', path.basename(this.dir), `${this.id}.jsonl`);
    }

    /** Adds a call, or its result, to the transcript as Claude Code does. */
    record(content: Record<string, unknown>): void {
        fs.mkdirSync(path.dirname(this.transcript()), { recursive: true });
        fs.appendFileSync(this.transcript(), `${JSON.stringify({ message: { content: [content] } })}\n`);
    }

    /** A hook of the tool's own: the call it is about is in the session. */
    async hook(fields: Record<string, unknown>): Promise<Reply> {
        const { tool_use_id: call, tool_name: name, tool_input: input } = fields;
        if (this.tool !== 'claude' || !call) return this.fire(fields);
        const { answers: _answers, ...given } = (input ?? {}) as Record<string, unknown>;
        this.record({ type: 'tool_use', id: call, name, input: given });
        const reply = await this.fire(fields);
        if (fields.hook_event_name === 'PostToolUse') this.record({ type: 'tool_result', tool_use_id: call, content: 'done' });
        return reply;
    }

    /** The payload alone, as anything that can start a process may send it. */
    async fire(fields: Record<string, unknown>): Promise<Reply> {
        const event = readAgentEvent(JSON.stringify({ ...this.common(), ...fields }), this.dir, this.tool)!;
        const out = replyTo(event, await atMoment(event, PLAN_PARTS));
        const reply = out ? JSON.parse(out) : {};
        const specific = reply.hookSpecificOutput ?? {};
        const refused = specific.permissionDecision === 'deny' ? specific.permissionDecisionReason : reply.permission === 'deny' ? reply.agent_message : undefined;
        return {
            ...(specific.permissionDecision === 'ask' ? { ask: specific.permissionDecisionReason } : {}), ...(refused ? { deny: refused } : {}),
            agent: [refused, specific.additionalContext, reply.additional_context].filter(Boolean).join('\n'), person: [reply.systemMessage, reply.user_message].filter(Boolean).join('\n'),
        };
    }

    prompt(prompt: string): Promise<Reply> {
        return this.hook({ hook_event_name: this.tool === 'cursor' ? 'beforeSubmitPrompt' : 'UserPromptSubmit', prompt });
    }

    /** An edit as the tool makes one: asked about first, written when it may be (or the person says yes), told after. */
    async edit(file: string, text: string, person: 'yes' | 'no' = 'no'): Promise<{ before: Reply; after?: Reply }> {
        const id = `call-${++calls}`;
        const [pre, post] = this.tool === 'cursor' ? ['preToolUse', 'postToolUse'] : ['PreToolUse', 'PostToolUse'];
        const tool = this.tool === 'codex'
            ? { tool_name: 'apply_patch', tool_input: { command: `*** Begin Patch\n*** ${fs.existsSync(path.join(this.dir, file)) ? 'Update' : 'Add'} File: ${file}\n${text.split('\n').map(l => `+${l}`).join('\n')}\n*** End Patch` } }
            : this.tool === 'cursor' ? { tool_name: 'Write', tool_input: { path: path.join(this.dir, file), contents: text } } : { tool_name: 'Write', tool_input: { file_path: path.join(this.dir, file), content: text } };
        const before = await this.hook({ hook_event_name: pre, ...tool, tool_use_id: id });
        if (before.deny || (before.ask && person === 'no')) return { before };
        this.write(file, text);
        return { before, after: await this.hook({ hook_event_name: post, ...tool, tool_use_id: id, tool_response: { success: true } }) };
    }

    /** A shell command that writes files, between the hooks around it. */
    async shell(command: string, work: () => void): Promise<Reply> {
        const id = `call-${++calls}`;
        recordToolStart(this.dir, id);
        work();
        return this.hook({ hook_event_name: this.tool === 'cursor' ? 'postToolUse' : 'PostToolUse', tool_name: this.tool === 'cursor' ? 'Shell' : 'Bash', tool_input: { command }, tool_use_id: id, tool_response: { stdout: '' } });
    }

    /** The built CLI, run from the agent's own shell. */
    rigour(args: string[], input = ''): { out: string; code: number | null } {
        const run = spawnSync(process.execPath, [BIN, ...args], { cwd: this.dir, encoding: 'utf8', input, env: { ...process.env, CLAUDECODE: '1', FORCE_COLOR: '0' } });
        return { out: `${run.stdout}${run.stderr}`, code: run.status };
    }

    /** Claude Code's plan mode, with the person's approval. */
    approve(plan: string): Promise<Reply> {
        return this.hook({ hook_event_name: 'PostToolUse', tool_name: 'ExitPlanMode', tool_use_id: `call-${++calls}`, tool_input: { plan, planFilePath: '/plans/p.md' }, tool_response: { plan, filePath: '/plans/p.md' } });
    }
}
