/**
 * One shape for what an agent's hook says, whichever agent it is: Claude Code, Codex and Cursor name the same moments,
 * tools and fields differently. Everything that acts on a hook reads this, so a check or a briefing is written once.
 *
 * Read from each tool's own documentation: Claude Code's hooks reference, Codex's hooks page and Cursor's.
 */
import path from 'path';
import { patchedFiles } from './apply-patch.js';

export type AgentTool = 'claude' | 'codex' | 'cursor';

/**
 * `start` a session began or its context was shortened (Cursor: is about to be); `helper` a subagent began; `prompt` a message was sent; `edit`
 * and `edited`, `command` and `ran`, before and after a file is written or a command runs; `asked` a question tool or a
 * plan came back from the person; `stop` the agent is about to finish; `other` anything else.
 */
export type Moment = 'start' | 'helper' | 'prompt' | 'edit' | 'edited' | 'command' | 'ran' | 'asked' | 'stop' | 'other';

export interface AgentEvent {
    tool: AgentTool;
    moment: Moment;
    /** The hook's own name, which the reply must repeat. */
    name: string;
    cwd: string;
    session: string;
    /** `startup`, `resume`, `clear`, `compact` or `fork`, at a start. */
    source?: string;
    prompt?: string;
    toolName: string;
    /** The files the call writes, absolute. */
    files: string[];
    /** What the call puts in them. */
    written: string;
    command?: string;
    /** The call's own id: the same before and after it runs. */
    call?: string;
    /** The session's own record, where the tool says which file it is. */
    transcript?: string;
    /** The permission mode the session is in, where the tool says. */
    mode?: string;
    /** The subagent it happened in. */
    helper?: string;
    input: Record<string, unknown>;
    response: unknown;
}

const MOMENTS: Record<string, Moment> = {
    SessionStart: 'start', sessionStart: 'start', preCompact: 'start', SubagentStart: 'helper', UserPromptSubmit: 'prompt', beforeSubmitPrompt: 'prompt',
    beforeShellExecution: 'command', afterShellExecution: 'ran', afterFileEdit: 'edited', Stop: 'stop', stop: 'stop',
};
const EDITS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'Delete']);
const COMMANDS = new Set(['Bash', 'Shell', 'PowerShell']);
const ASKS = new Set(['AskUserQuestion', 'ExitPlanMode']);

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});

function momentOf(name: string, toolName: string): Moment {
    if (MOMENTS[name]) return MOMENTS[name];
    // A command that failed may have written all the same; an edit that failed wrote nothing.
    if (/^posttoolusefailure$/i.test(name)) return COMMANDS.has(toolName) ? 'ran' : 'other';
    const before = /^pretooluse$/i.test(name);
    if (!before && !/^posttooluse$/i.test(name)) return 'other';
    if (EDITS.has(toolName)) return before ? 'edit' : 'edited';
    if (COMMANDS.has(toolName)) return before ? 'command' : 'ran';
    return !before && ASKS.has(toolName) ? 'asked' : 'other';
}

/** Cursor sends its version with every event; `told` is what the installed command says it was written for. */
function toolOf(payload: Record<string, unknown>, told?: AgentTool): AgentTool {
    if (payload.cursor_version !== undefined || /^[a-z]/.test(text(payload.hook_event_name))) return 'cursor';
    return told === 'codex' ? 'codex' : 'claude';
}

/** What an edit's fields put in the file: a Write's content, an Edit's new text, each of a MultiEdit's or of Cursor's edits. */
function writtenBy(input: Record<string, unknown>): string {
    const edits = Array.isArray(input.edits) ? input.edits.map(edit => text(record(edit).new_string)) : [];
    return [text(input.content), text(input.contents), text(input.new_string), text(input.new_source), ...edits].filter(Boolean).join('\n');
}

/** A hook's payload as an event; undefined when it is not one of these tools' (not JSON, or no event named). */
export function readAgentEvent(stdin: string, fallbackCwd: string, told?: AgentTool): AgentEvent | undefined {
    let payload: Record<string, unknown>;
    try {
        payload = record(JSON.parse(stdin));
    } catch {
        return undefined;
    }
    const name = text(payload.hook_event_name);
    if (!name) return undefined;
    const toolName = text(payload.tool_name);
    const moment = momentOf(name, toolName);
    const roots = Array.isArray(payload.workspace_roots) ? payload.workspace_roots.map(text).filter(Boolean) : [];
    const cwd = text(payload.cwd) || roots[0] || fallbackCwd;
    // Cursor's afterFileEdit has the file and its edits at the top level, not under a tool's input.
    const input = name === 'afterFileEdit' ? payload : record(payload.tool_input);
    const patch = toolName === 'apply_patch' ? patchedFiles(text(input.command) || text(input.input)) : undefined;
    const named = patch?.files ?? [text(input.file_path) || text(input.notebook_path) || text(input.path)].filter(Boolean);
    const source = name === 'preCompact' ? 'compact' : text(payload.source);
    const edits = moment === 'edit' || moment === 'edited';
    return {
        tool: toolOf(payload, told), moment, name, cwd, toolName, input,
        session: text(payload.session_id) || text(payload.conversation_id),
        ...(source ? { source } : {}),
        ...(typeof payload.prompt === 'string' ? { prompt: payload.prompt } : {}),
        files: edits ? named.map(file => path.resolve(cwd, file)) : [],
        written: edits ? patch?.written ?? writtenBy(input) : '',
        ...(moment === 'command' || moment === 'ran' ? { command: text(input.command) || text(payload.command) } : {}),
        ...(text(payload.tool_use_id) ? { call: text(payload.tool_use_id) } : {}),
        ...(text(payload.transcript_path) ? { transcript: text(payload.transcript_path) } : {}),
        ...(text(payload.permission_mode) ? { mode: text(payload.permission_mode) } : {}),
        ...(text(payload.agent_id) || text(payload.subagent_id) ? { helper: text(payload.agent_id) || text(payload.subagent_id) } : {}),
        response: payload.tool_response ?? payload.tool_output,
    };
}
