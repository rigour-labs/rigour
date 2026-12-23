/**
 * Cursor's hooks: `.cursor/hooks.json`. The check after an edit and the stop review have commands of their own; the rest
 * runs the one that does everything at a moment (hooks-run.ts). A start is registered beside a prompt since a Cursor
 * version may pass on what only one of them adds, and the moment before it shortens the context, since the briefing is
 * due again after it.
 */
import { STOP_MAX_ATTEMPTS } from '@rigour-labs/core';
import { checkerToShellCommand, runHookCommand, stopHookCommand } from './hooks-line.js';
import type { CheckerCommandSpec, GeneratedFile } from './hooks-types.js';
import { jsonText } from './json-file.js';

/** Seconds Cursor waits for what reads local files only. */
const LOCAL_READS_S = 30;

export function generateCursorHooks(checker: CheckerCommandSpec, block: boolean, dlp: boolean = true, brief: boolean = false): GeneratedFile[] {
    const blockFlag = block ? ' --block' : '';
    const run = [{ command: runHookCommand(checker, 'cursor', { dlp }), timeout: LOCAL_READS_S }];
    const scan = [{ command: `${checkerToShellCommand(checker)} --mode dlp --stdin` }];
    const hookEntries: Record<string, unknown[]> = {
        ...(brief ? { sessionStart: run, preCompact: run, beforeSubmitPrompt: run, preToolUse: run.map(hook => ({ ...hook, matcher: 'Write' })) } : dlp ? { beforeSubmitPrompt: scan } : {}),
        afterFileEdit: [{ command: `${checkerToShellCommand(checker)} --stdin${blockFlag}` }],
        stop: [{ command: stopHookCommand(checker, 'cursor'), loop_limit: STOP_MAX_ATTEMPTS }],
    };
    const hooks = { version: 1, hooks: hookEntries };
    return [{
        path: '.cursor/hooks.json',
        content: jsonText(hooks),
        description: `Cursor hooks — ${brief ? 'briefing at each task and file, ' : ''}${dlp ? 'credential checks before a prompt or a write, ' : ''}afterFileEdit quality checks, stop review before done`,
    }];
}
