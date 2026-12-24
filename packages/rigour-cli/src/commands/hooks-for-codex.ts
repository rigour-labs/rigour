/**
 * Codex's hooks: `.codex/hooks.json`, in its home for a personal install and in a project the person trusts for a
 * team's. Every moment runs the same command (hooks-run.ts), so nothing Rigour adds later changes this file: Codex
 * trusts a hook by its text, and skips a changed one, without a word, until the person trusts it again in `/hooks`.
 * For the same reason no version is in it: the launcher it runs holds that.
 */
import { runHookCommand } from './hooks-line.js';
import type { CheckerCommandSpec, GeneratedFile } from './hooks-types.js';
import { jsonText } from './json-file.js';

export const CODEX_HOOKS = '.codex/hooks.json';

/** What the person must do once, and why nothing happens until they do. */
export const CODEX_TRUST = 'Codex runs a hook only once you trust it, and skips it silently until then: start codex, type /hooks and trust Rigour\'s';

/** Its edits come through one tool, its shell through the other. */
const WRITES = '^(apply_patch|Bash)$';
const LOCAL_READS_S = 30;
const EDIT_CHECK_S = 60;
const STOP_REVIEW_S = 120;

export function generateCodexHooks(checker: CheckerCommandSpec, block: boolean, dlp: boolean = true, brief: boolean = false): GeneratedFile[] {
    const command = runHookCommand(checker, 'codex', { block, dlp, brief });
    const at = (timeout: number, matcher?: string) => [{ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command, timeout }] }];
    const hooks = {
        ...(brief ? { SessionStart: at(LOCAL_READS_S), SubagentStart: at(LOCAL_READS_S), UserPromptSubmit: at(LOCAL_READS_S) } : {}),
        PreToolUse: at(LOCAL_READS_S, WRITES), // without the secret check too: it notes when a shell call starts, for the check after it
        PostToolUse: at(EDIT_CHECK_S, WRITES),
        Stop: at(STOP_REVIEW_S),
    };
    return [{
        path: CODEX_HOOKS,
        content: jsonText({ hooks }),
        description: `Codex hooks — ${brief ? 'briefing at each task, ' : ''}checks before and after each edit and command, stop review before done`,
    }];
}
