/**
 * Stands in for an agent: sends the payloads Claude Code, Codex and Cursor document to the hooks a project's own config
 * installs, by the very command lines in it, and acts on the answers as the tool would. It seeds the history a session
 * starts from, and plays the made-up sessions of the self-check. No AI is involved.
 */
import fs from 'node:fs';
import path from 'node:path';
import { run, writeFiles } from './exec.mjs';

const CONFIG = { claude: '.claude/settings.json', codex: '.codex/hooks.json', cursor: '.cursor/hooks.json' };
const NAMES = {
    claude: { prompt: 'UserPromptSubmit', before: 'PreToolUse', after: 'PostToolUse', stop: 'Stop' },
    cursor: { prompt: 'beforeSubmitPrompt', before: 'preToolUse', after: 'postToolUse', stop: 'stop' },
};
NAMES.codex = NAMES.claude;
/** The variable each tool sets in the shell of its agent. */
const AGENT_SHELL = { claude: { CLAUDECODE: '1', CLAUDE_CODE_CHILD_SESSION: '1' }, codex: { CODEX_SANDBOX: 'seatbelt' }, cursor: { CURSOR_AGENT: '1' } };

function patch(cwd, file, text, isNew) {
    const now = isNew ? [] : fs.readFileSync(path.join(cwd, file), 'utf8').split('\n').map(line => `-${line}`);
    return ['*** Begin Patch', `*** ${isNew ? 'Add' : 'Update'} File: ${file}`, ...now, ...text.split('\n').map(line => `+${line}`), '*** End Patch'].join('\n');
}

export class Driver {
    /** `cwd` the folder the agent works in; `env` what its tool runs with; `asked` answers a permission prompt: true lets the edit through. */
    constructor({ tool, cwd, env, session, asked = () => false }) {
        Object.assign(this, { tool, cwd, env, session, asked, calls: 0 });
        this.hooks = JSON.parse(fs.readFileSync(path.join(cwd, CONFIG[tool]), 'utf8')).hooks;
    }

    common() {
        if (this.tool === 'cursor') return { conversation_id: this.session, generation_id: 'g1', cursor_version: '3.24.9', workspace_roots: [this.cwd], transcript_path: null };
        return { session_id: this.session, cwd: this.cwd, permission_mode: this.tool === 'claude' ? 'acceptEdits' : 'default', transcript_path: null, ...(this.tool === 'codex' ? { turn_id: 't1', model: 'none' } : {}) };
    }

    /** Sends one event to every hook that takes it; what they answered. */
    async fire(moment, fields = {}) {
        const name = NAMES[this.tool][moment];
        const takes = group => !group.matcher || new RegExp(`^(?:${group.matcher})$`).test(fields.tool_name ?? '');
        const commands = (this.hooks[name] ?? []).filter(takes).flatMap(group => (group.hooks ?? [group]).map(hook => hook.command));
        const replies = [];
        for (const command of commands) {
            const ran = await run(command, [], { shell: true, cwd: this.cwd, env: { ...this.env, ...(this.tool === 'claude' ? { CLAUDE_PROJECT_DIR: this.cwd } : {}) }, input: JSON.stringify({ ...this.common(), hook_event_name: name, ...fields }) });
            // Claude Code reads exit code 2 as a refusal, with the reason on stderr.
            if (ran.code === 2) replies.push(moment === 'before' ? { hookSpecificOutput: { permissionDecision: 'deny' } } : { decision: 'block', reason: ran.err });
            else if (ran.code !== 0) throw new Error(`the ${name} hook failed (${ran.code}): ${ran.err.slice(0, 800)}`);
            else if (ran.out.trim()) replies.push(JSON.parse(ran.out));
        }
        return replies;
    }

    prompt(prompt) {
        return this.fire('prompt', { prompt });
    }

    /** One file written the way the tool writes it, between its hooks; false when Rigour kept it from being written. */
    async write(file, text) {
        const full = path.join(this.cwd, file);
        const id = `call-${++this.calls}`;
        const call = this.tool === 'codex'
            ? { tool_name: 'apply_patch', tool_input: { command: patch(this.cwd, file, text, !fs.existsSync(full)) } }
            : { tool_name: 'Write', tool_input: { file_path: full, content: text } };
        const before = await this.fire('before', { ...call, tool_use_id: id });
        const decision = before.map(reply => reply.permission ?? reply.hookSpecificOutput?.permissionDecision).find(said => said === 'deny' || said === 'ask');
        if (decision === 'deny' || (decision === 'ask' && !await this.asked(file))) return false;
        writeFiles(this.cwd, { [file]: text });
        await this.fire('after', { ...call, tool_use_id: id, ...(this.tool === 'cursor' ? { tool_output: '{"success":true}' } : { tool_response: { success: true } }) });
        return true;
    }

    /** The end of a turn; what holds the agent, or '' when it may finish. */
    async stop() {
        const replies = await this.fire('stop', this.tool === 'cursor' ? { status: 'completed', loop_count: 0 } : { stop_hook_active: false });
        return replies.map(reply => reply.followup_message ?? (reply.decision === 'block' ? reply.reason : '')).filter(Boolean).join('\n');
    }

    /** `rigour ...` in the agent's own shell. */
    rigour(args, input) {
        const entry = path.join(this.cwd, 'node_modules', '@rigour-labs', 'cli', 'dist', 'bin.js');
        return run(process.execPath, [entry, ...args], { cwd: this.cwd, env: { ...this.env, ...AGENT_SHELL[this.tool] }, input });
    }
}
