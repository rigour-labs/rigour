import path from 'path';
import { describe, expect, it } from 'vitest';
import { patchedFiles, patchParts } from './apply-patch.js';
import { readAgentEvent, type AgentTool } from './event.js';
import { replyTo } from './say.js';

const read = (payload: unknown, told?: AgentTool) => readAgentEvent(JSON.stringify(payload), '/elsewhere', told)!;
const claude = { session_id: 's', cwd: '/repo', permission_mode: 'default' };
const cursor = { conversation_id: 'c', cursor_version: '3.24.9', workspace_roots: ['/repo'] };
const PATCH = ['*** Begin Patch', '*** Update File: src/a.ts', '@@', '-old', '+const a = 1;', '*** Add File: src/b.ts', '+export const b = 2;', '*** Update File: src/c.ts', '*** Move to: src/d.ts', '*** Delete File: src/e.ts', '*** End Patch'].join('\n');

describe('one shape for every agent\'s hook', () => {
    it.each([
        ['Claude Code', read({ ...claude, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: '/repo/src/a.ts', new_string: 'x' }, tool_use_id: 't1' }), 'claude'],
        ['Codex', read({ ...claude, hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command: '*** Update File: src/a.ts\n+x' }, tool_use_id: 't1' }, 'codex'), 'codex'],
        ['Cursor', read({ ...cursor, hook_event_name: 'preToolUse', tool_name: 'Write', tool_input: { path: 'src/a.ts', contents: 'x' }, tool_use_id: 't1' }), 'cursor'],
    ])('%s is about to write a file', (_name, event, tool) => {
        expect(event).toMatchObject({ tool, moment: 'edit', written: 'x', call: 't1', files: [path.resolve('/repo', 'src/a.ts')] });
    });

    it('reads each tool\'s other moments', () => {
        expect(read({ ...claude, hook_event_name: 'UserPromptSubmit', prompt: 'add paging' })).toMatchObject({ moment: 'prompt', prompt: 'add paging', session: 's' });
        expect(read({ ...cursor, hook_event_name: 'beforeSubmitPrompt', prompt: 'add paging' })).toMatchObject({ tool: 'cursor', moment: 'prompt', session: 'c', cwd: '/repo' });
        expect(read({ ...claude, hook_event_name: 'SessionStart', source: 'compact' }, 'codex')).toMatchObject({ tool: 'codex', moment: 'start', source: 'compact' });
        expect(read({ ...claude, hook_event_name: 'SubagentStart', agent_id: 'h1' })).toMatchObject({ moment: 'helper', helper: 'h1' });
        expect(read({ ...claude, hook_event_name: 'PostToolUse', tool_name: 'ExitPlanMode', tool_response: { plan: '1. do it' } })).toMatchObject({ moment: 'asked', response: { plan: '1. do it' } });
        expect(read({ ...claude, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } })).toMatchObject({ moment: 'command', command: 'npm test', files: [] });
        expect(read({ ...cursor, hook_event_name: 'afterFileEdit', file_path: '/repo/a.ts', edits: [{ old_string: 'o', new_string: 'n' }] })).toMatchObject({ moment: 'edited', written: 'n' });
        expect(read({ ...claude, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'a.ts' } })).toMatchObject({ moment: 'other', files: [] });
    });

    it('reads Cursor about to shorten its context as a start that lost it', () => {
        expect(read({ ...cursor, hook_event_name: 'preCompact', trigger: 'auto' })).toMatchObject({ moment: 'start', source: 'compact' });
    });

    it('knows Cursor running a hook written for Claude Code', () => {
        expect(read({ ...cursor, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: {} }, 'claude').tool).toBe('cursor');
    });

    it('is nothing for input that names no event', () => {
        expect(readAgentEvent('not json', '/')).toBeUndefined();
        expect(readAgentEvent('{"files":["a.ts"]}', '/')).toBeUndefined();
    });

    it('finds every file of a Codex patch, a rename by both names', () => {
        expect(patchParts(PATCH).filter(part => part.written)).toEqual([{ file: 'src/a.ts', written: 'const a = 1;', replaced: 'old' }, { file: 'src/b.ts', written: 'export const b = 2;', replaced: '' }]);
        expect(patchedFiles(PATCH)).toEqual({ files: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts'], written: 'const a = 1;\nexport const b = 2;' });
    });
});

describe('the answer, in each agent\'s own words', () => {
    const before = (mode: string) => read({ ...claude, permission_mode: mode, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: {} });
    const inCursor = read({ ...cursor, hook_event_name: 'preToolUse', tool_name: 'Write', tool_input: {} });
    const said = (event: ReturnType<typeof read>, say: Parameters<typeof replyTo>[1]) => JSON.parse(replyTo(event, say) || 'null');

    it('lets the person decide in Claude Code\'s own prompt, and refuses where no person would see it', () => {
        expect(said(before('default'), { ask: 'outside the plan' }).hookSpecificOutput).toEqual({ hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'outside the plan' });
        expect(said(before('bypassPermissions'), { ask: 'outside the plan' }).hookSpecificOutput.permissionDecision).toBe('deny');
        const codex = read({ ...claude, hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command: '' } }, 'codex');
        expect(said(codex, { ask: 'outside the plan' }).hookSpecificOutput.permissionDecision).toBe('deny');
    });

    it('tells Cursor\'s agent why in every field a version has read', () => {
        expect(said(inCursor, { deny: 'no', context: ['brief'] })).toEqual({ permission: 'deny', user_message: 'no', agent_message: 'no', additional_context: 'brief' });
        expect(said(inCursor, { context: ['brief'] })).toEqual({ permission: 'allow', additional_context: 'brief' });
        expect(said(read({ ...cursor, hook_event_name: 'beforeSubmitPrompt', prompt: 'x' }), { context: ['a', '', 'b'] })).toEqual({ continue: true, additional_context: 'a\n\nb' });
    });

    it('keeps what is for the person out of what the agent reads', () => {
        const reply = said(read({ ...claude, hook_event_name: 'UserPromptSubmit', prompt: 'x' }), { context: ['brief'], toPerson: 'answer: yes 4821' });
        expect(reply).toEqual({ systemMessage: 'answer: yes 4821', hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'brief' } });
    });

    it('after a call ran, a refusal is what the agent must put right', () => {
        expect(['Bash', 'Edit'].map(tool_name => read({ ...claude, hook_event_name: 'PostToolUseFailure', tool_name, tool_input: { command: 'x' } }).moment)).toEqual(['ran', 'other']);
        const after = (told: AgentTool) => read({ ...claude, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'x' } }, told);
        for (const told of ['claude', 'codex'] as const) expect(said(after(told), { deny: 'undo it', context: ['more'] })).toEqual({ decision: 'block', reason: 'undo it', hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'more' } });
        expect(said(read({ ...cursor, hook_event_name: 'postToolUse', tool_name: 'Write', tool_input: {} }), { deny: 'undo it' })).toEqual({ additional_context: 'undo it' });
    });

    it('a hook written for Claude Code can refuse in Cursor too, and an answer nobody needs is not an "allow"', () => {
        expect(said(read({ ...cursor, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: {} }), { deny: 'no' })).toMatchObject({ permission: 'deny' });
        expect(replyTo(inCursor, {})).toBe('');
    });

    it('what the person is told and the agent may read reaches Cursor\'s person at a prompt; what it may not read never does', () => {
        const prompt = read({ ...cursor, hook_event_name: 'beforeSubmitPrompt', prompt: 'x' });
        expect(said(prompt, { notice: 'a key?', toPerson: 'yes 4821' })).toEqual({ continue: true, user_message: 'a key?' });
    });

    it('says nothing when there is nothing to say, and never more than a tool passes on', () => {
        expect(replyTo(before('default'), {})).toBe('');
        expect(said(before('default'), { context: ['x'.repeat(20_000)] }).hookSpecificOutput.additionalContext.length).toBeLessThan(10_000);
    });
});
