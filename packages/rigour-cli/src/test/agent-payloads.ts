/**
 * Tests only: what Claude Code, Codex and Cursor send a hook, field for field as their hook documentation lists them, and
 * a machine where `rigour setup` installed Rigour's hooks for all three. A payload is sent to every installed hook whose
 * event and matcher take it, by the very command line in the agent's config, each in a process of its own.
 */
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AgentTool } from '../agents/event.js';

const CONFIG: Record<AgentTool, string> = { claude: '.claude/settings.json', codex: '.codex/hooks.json', cursor: '.cursor/hooks.json' };

type Payload = Record<string, unknown> & { hook_event_name: string };

/** The fields every event of an agent has. */
function common(tool: AgentTool, repo: string, session: string): Record<string, unknown> {
    if (tool === 'claude') return { session_id: session, prompt_id: '550e8400-e29b-41d4-a716-446655440000', transcript_path: '/tmp/transcript.jsonl', cwd: repo, permission_mode: 'default' };
    if (tool === 'codex') return { session_id: session, turn_id: 'turn-1', transcript_path: null, cwd: repo, model: 'gpt-5.6-codex', permission_mode: 'default' };
    return { conversation_id: session, generation_id: '490b90b7-a2ce-4c2c-bb76-cb77b125df2f', model: 'composer-2', hook_event_name: '', cursor_version: '3.24.9', workspace_roots: [repo], user_email: null, transcript_path: null };
}

export class AgentMachine {
    readonly root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hooks-')));
    readonly repo = path.join(this.root, 'repo');
    readonly home = path.join(this.root, 'home');
    private readonly bin: string;

    constructor(bin: string) {
        this.bin = bin;
        for (const dir of ['.claude', '.codex', '.cursor']) fs.mkdirSync(path.join(this.home, dir), { recursive: true });
        fs.mkdirSync(this.repo);
        this.git('init', '-q', '-b', 'main');
        this.git('config', 'user.email', 'pat@example.com');
        this.git('config', 'user.name', 'Pat');
        this.git('config', 'commit.gpgsign', 'false');
    }

    readonly git = (...args: string[]): string => execFileSync('git', args, { cwd: this.repo, encoding: 'utf8' }).trim();

    write(file: string, text: string): string {
        const full = path.join(this.repo, file);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, text);
        return full;
    }

    /** The test's own throwaway homes; an agent sets its project's folder only where its documentation says so. */
    env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
        return { ...process.env, RIGOUR_AGENT_HOME: this.home, RIGOUR_UPDATE_CHECK: '0', RIGOUR_TELEMETRY: '0', ...extra };
    }

    rigour(...args: string[]): { status: number | null; stdout: string; stderr: string } {
        return spawnSync(process.execPath, [this.bin, ...args], { cwd: this.repo, env: this.env(), encoding: 'utf8', timeout: 100_000 });
    }

    config(tool: AgentTool): { hooks: Record<string, any[]> } {
        return JSON.parse(fs.readFileSync(path.join(this.home, CONFIG[tool]), 'utf8'));
    }

    /**
     * Sends an event to the hooks installed for `tool`; `as` an agent that also runs another's hooks. Each hook's stdout
     * is parsed as the agent would: text that is no JSON fails the test.
     */
    fire(tool: AgentTool, session: string, payload: Payload, as: AgentTool = tool, extra: Record<string, string> = {}): { replies: any[]; stderr: string; exits: Array<number | null> } {
        const sent = { ...common(as, this.repo, session), ...payload };
        const matched = String(payload.tool_name ?? payload.source ?? '');
        const groups = (this.config(tool).hooks[payload.hook_event_name] ?? []).filter(group => !group.matcher || new RegExp(`^(?:${group.matcher})$`).test(matched));
        const commands: string[] = groups.flatMap(group => (group.hooks ?? [group]).map((hook: { command: string }) => hook.command));
        const runs = commands.map(command => spawnSync(command, {
            shell: true, input: JSON.stringify(sent), encoding: 'utf8', timeout: 100_000,
            // Cursor starts a person's own hooks in ~/.cursor: the project is in the payload.
            cwd: as === 'cursor' ? path.join(this.home, '.cursor') : this.repo,
            env: this.env({ ...(as === 'claude' ? { CLAUDE_PROJECT_DIR: this.repo } : {}), ...extra }),
        }));
        return {
            replies: runs.map(run => run.stdout.trim()).filter(Boolean).map(text => JSON.parse(text)),
            stderr: runs.map(run => run.stderr).join('\n'), exits: runs.map(run => run.status),
        };
    }
}

/** What a reply adds to the agent's context, whichever tool reads it. */
export const added = (replies: any[]): string => replies.map(reply => reply.hookSpecificOutput?.additionalContext ?? reply.additional_context ?? '').filter(Boolean).join('\n');

/** Each moment's event for each tool. */
export const EVENTS: Record<AgentTool, {
    prompt(text: string): Payload;
    before(file: string, text: string): Payload;
    after(file: string, text: string): Payload;
    stop(extra?: object): Payload;
}> = {
    claude: {
        prompt: prompt => ({ hook_event_name: 'UserPromptSubmit', prompt }),
        before: (file_path, content) => ({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path, content }, tool_use_id: 'toolu_1' }),
        after: (file_path, content) => ({ hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path, content }, tool_response: { filePath: file_path, success: true }, tool_use_id: 'toolu_1', duration_ms: 12 }),
        stop: extra => ({ hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'Done.', background_tasks: [], session_crons: [], ...extra }),
    },
    codex: {
        prompt: prompt => ({ hook_event_name: 'UserPromptSubmit', prompt }),
        before: (file, text) => ({ hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_use_id: 'call_1', tool_input: { command: patch(file, text) } }),
        after: (file, text) => ({ hook_event_name: 'PostToolUse', tool_name: 'apply_patch', tool_use_id: 'call_1', tool_input: { command: patch(file, text) }, tool_response: 'Success. Updated the following files:\nM file\n' }),
        stop: extra => ({ hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'Done.', ...extra }),
    },
    cursor: {
        prompt: prompt => ({ hook_event_name: 'beforeSubmitPrompt', prompt, attachments: [] }),
        before: (file_path, content) => ({ hook_event_name: 'preToolUse', tool_name: 'Write', tool_input: { file_path, content }, tool_use_id: 'abc123', cwd: '', agent_message: 'Writing it' }),
        after: (file_path, content) => ({ hook_event_name: 'postToolUse', tool_name: 'Write', tool_input: { file_path, content }, tool_output: '{"success":true}', tool_use_id: 'abc123', cwd: '', duration: 12 }),
        stop: extra => ({ hook_event_name: 'stop', status: 'completed', loop_count: 0, ...extra }),
    },
};

function patch(file: string, text: string): string {
    return ['*** Begin Patch', `*** Add File: ${file}`, ...text.split('\n').map(line => `+${line}`), '*** End Patch'].join('\n');
}
