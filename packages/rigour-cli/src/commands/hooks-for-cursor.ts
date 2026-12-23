/** Cursor's hooks: `.cursor/hooks.json`. */
import { STOP_MAX_ATTEMPTS } from '@rigour-labs/core';
import { checkerToShellCommand, stopHookCommand } from './hooks-line.js';
import type { CheckerCommandSpec, GeneratedFile } from './hooks-types.js';
import { jsonText } from './json-file.js';

export function generateCursorHooks(checker: CheckerCommandSpec, block: boolean, dlp: boolean = true): GeneratedFile[] {
    const blockFlag = block ? ' --block' : '';
    const checkerCommand = checkerToShellCommand(checker);
    const hookEntries: Record<string, unknown[]> = {
        afterFileEdit: [{ command: `${checkerCommand} --stdin${blockFlag}` }],
        stop: [{ command: stopHookCommand(checker, 'cursor'), loop_limit: STOP_MAX_ATTEMPTS }],
    };
    if (dlp) {
        hookEntries.beforeSubmitPrompt = [{ command: `${checkerCommand} --mode dlp --stdin` }];
    }
    const hooks = { version: 1, hooks: hookEntries };

    return [{
        path: '.cursor/hooks.json',
        content: jsonText(hooks),
        description: dlp
            ? 'Cursor hooks — afterFileEdit quality checks, stop review before done, beforeSubmitPrompt DLP warnings'
            : 'Cursor hooks — afterFileEdit quality checks, stop review before done',
    }];
}
