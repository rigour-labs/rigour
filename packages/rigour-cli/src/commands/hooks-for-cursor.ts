/**
 * Cursor's hooks: `.cursor/hooks.json`. Installed with briefings, every moment but the finish
 * runs the one command that does everything at it (hooks-run.ts). A start is registered beside a prompt since a Cursor
 * version may pass on what only one of them adds, and the moment before it shortens the context, since the briefing is
 * due again after it.
 */
import { STOP_MAX_ATTEMPTS } from '@rigour-labs/core';
import { checkerToShellCommand, runHookCommand, stopHookCommand } from './hooks-line.js';
import type { CheckerCommandSpec, GeneratedFile } from './hooks-types.js';
import { jsonText } from './json-file.js';

/** Seconds Cursor waits for what reads local files only. */
const LOCAL_READS_S = 30;
const EDIT_CHECK_S = 60;

/** The tools that change files: its edits, its deletions, and its shell. */
const on = (matcher: string, hooks: Array<{ command: string; timeout: number }>) => hooks.map(hook => ({ ...hook, matcher }));
const WRITES = 'Write|Delete|Shell';

export function generateCursorHooks(checker: CheckerCommandSpec, block: boolean, dlp: boolean = true, brief: boolean = false): GeneratedFile[] {
    const blockFlag = block ? ' --block' : '';
    const run = [{ command: runHookCommand(checker, 'cursor', { dlp }), timeout: LOCAL_READS_S }];
    const scan = [{ command: `${checkerToShellCommand(checker)} --mode dlp --stdin` }];
    const check = [{ command: runHookCommand(checker, 'cursor', { block, dlp }), timeout: EDIT_CHECK_S }];
    const hookEntries: Record<string, unknown[]> = {
        // After a tool, Cursor adds what a hook says to what the agent knows; after a file edit it does not.
        ...(brief
            ? { sessionStart: run, preCompact: run, beforeSubmitPrompt: run, preToolUse: on(WRITES, run), postToolUse: on(WRITES, check), postToolUseFailure: on('Shell', check) }
            : { ...(dlp ? { beforeSubmitPrompt: scan } : {}), afterFileEdit: [{ command: `${checkerToShellCommand(checker)} --stdin${blockFlag}` }] }),
        stop: [{ command: stopHookCommand(checker, 'cursor'), loop_limit: STOP_MAX_ATTEMPTS }],
    };
    const hooks = { version: 1, hooks: hookEntries };
    return [{
        path: '.cursor/hooks.json',
        content: jsonText(hooks),
        description: `Cursor hooks — ${brief ? 'briefing at each task and file, ' : ''}${dlp ? 'credential checks before a prompt or a write, ' : ''}checks after each edit, stop review before done`,
    }];
}
