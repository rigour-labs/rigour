/** What the edit check and the secret check read from a hook's payload, in every shape an agent has sent it. */

export function parseStdinFiles(input: string): string[] {
    if (!input) {
        return [];
    }
    try {
        const payload = JSON.parse(input);
        if (Array.isArray(payload.files)) {
            return payload.files;
        }
        // Direct file_path (Cursor afterFileEdit, Claude Code)
        if (payload.file_path) {
            return [payload.file_path];
        }
        // Claude Code camelCase format
        if (payload.toolInput?.path) {
            return [payload.toolInput.path];
        }
        if (payload.toolInput?.file_path) {
            return [payload.toolInput.file_path];
        }
        // Cursor postToolUse: snake_case tool_input (may be object or string)
        if (payload.tool_input) {
            const ti = payload.tool_input;
            if (typeof ti === 'object' && ti !== null) {
                if (ti.file_path) return [ti.file_path];
                if (ti.notebook_path) return [ti.notebook_path]; // Claude Code NotebookEdit
                if (ti.path) return [ti.path];
            }
        }
        // Cursor postToolUse: file_path inside tool_output (JSON string)
        if (typeof payload.tool_output === 'string') {
            try {
                const toolOut = JSON.parse(payload.tool_output);
                if (toolOut.file_path) return [toolOut.file_path];
            } catch {
                // tool_output wasn't JSON
            }
        }
        return [];
    } catch {
        return input.split('\n').map(l => l.trim()).filter(Boolean);
    }
}

/** Every string a tool call carries (a Write's content, an Edit's new_string, a command), decoded, one per line. */
export function toolInputText(input: unknown): string {
    if (typeof input === 'string') return input;
    if (Array.isArray(input)) return input.map(toolInputText).filter(Boolean).join('\n');
    if (input && typeof input === 'object') return Object.values(input).map(toolInputText).filter(Boolean).join('\n');
    return '';
}

/** Cursor's own hook event names. Claude Code sends hook_event_name too (PreToolUse, PostToolUse, Stop, ...). */
const CURSOR_EVENTS = new Set([
    'beforeSubmitPrompt', 'beforeShellExecution', 'beforeMCPExecution', 'beforeReadFile', 'beforeTabFileRead',
    'afterFileEdit', 'afterTabFileEdit', 'afterShellExecution', 'afterMCPExecution', 'afterAgentResponse', 'afterAgentThought', 'stop',
]);

/**
 * Whether a stdin payload is from a Cursor hook, which expects { continue, user_message? } back. Known by Cursor's own
 * event names, never by the field being there: Claude Code's payloads carry hook_event_name as well, and read as
 * Cursor's they were scanned for a prompt they do not have (nothing checked). An unknown event is not Cursor's.
 */
export function isCursorHookPayload(payload: any): boolean {
    return !!payload && typeof payload.hook_event_name === 'string' && CURSOR_EVENTS.has(payload.hook_event_name);
}

/**
 * Extract text to scan from a Cursor beforeSubmitPrompt payload.
 * The prompt field contains the user's input text.
 */
export function extractCursorPromptText(payload: any): string {
    if (typeof payload.prompt === 'string') return payload.prompt;
    if (typeof payload.content === 'string') return payload.content;
    if (typeof payload.new_content === 'string') return payload.new_content;
    return '';
}
