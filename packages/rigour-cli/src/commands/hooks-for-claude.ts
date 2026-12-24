/** Claude Code's hooks: `.claude/settings.json`. */
import { DLP_TOOL_MATCHER } from '@rigour-labs/core';
import { PUSH_HOOK_TIMEOUT_S } from './hook-timeouts.js';
import { briefHookCommand, checkerToShellCommand, pushHookCommand, runHookCommand, stopHookCommand } from './hooks-line.js';
import type { CheckerCommandSpec, GeneratedFile } from './hooks-types.js';
import { jsonText } from './json-file.js';

/** Seconds Claude Code waits for the briefing: it reads local files only. */
const BRIEF_HOOK_TIMEOUT_S = 20;

/** Seconds Claude Code waits for the stop review before letting the agent stop. */
const STOP_HOOK_TIMEOUT_S = 120;

export function generateClaudeHooks(checker: CheckerCommandSpec, block: boolean, dlp: boolean = true, brief: boolean = false): GeneratedFile[] {
    const blockFlag = block ? ' --block' : '';
    const checkerCommand = checkerToShellCommand(checker);
    const hooks: Record<string, unknown[]> = {
        // Every write is checked, whichever tool made it: a shell command's writes too (shell-writes.ts).
        PostToolUse: [{
            matcher: "Write|Edit|MultiEdit|NotebookEdit|Bash",
            hooks: [{
                type: "command" as const,
                command: `${checkerCommand} --stdin${blockFlag}`,
            }]
        }],
    };

    // A command that fails may have written files too: Claude Code tells of it by another event.
    hooks.PostToolUseFailure = [{ matcher: 'Bash', hooks: [{ type: "command" as const, command: `${checkerCommand} --stdin${blockFlag}` }] }];

    // Before the agent finishes: review the branch against main (rigour hooks stop).
    hooks.Stop = [{
        hooks: [{ type: "command" as const, command: stopHookCommand(checker, 'claude'), timeout: STOP_HOOK_TIMEOUT_S }],
    }];

    // Before an agent's git push: the branch must pass the review, the project's tools and the reviewer.
    const preToolUse: unknown[] = [{
        matcher: "Bash",
        hooks: [{ type: "command" as const, command: pushHookCommand(checker), timeout: PUSH_HOOK_TIMEOUT_S }],
    }];
    // DLP: credentials in what the agent writes or runs, before it does; reads are recorded for observed context savings.
    // Not every tool: each match starts a process, so a search, a web fetch or an MCP call is not scanned.
    if (dlp) {
        preToolUse.push({
            matcher: DLP_TOOL_MATCHER,
            hooks: [{
                type: "command" as const,
                // With --brief, the same process also briefs on a file's first edit: no second process before each edit.
                command: `${checkerCommand} --mode dlp --stdin${brief ? ' --brief' : ''}`,
            }]
        });
    }
    hooks.PreToolUse = preToolUse;

    // Opt-in: the team's briefing for each task, at the prompt that starts it (rigour hooks brief), again after the context
    // was shortened and in short for a subagent, and the team's word on each file the first time the session edits it.
    if (brief) {
        hooks.UserPromptSubmit = [{ hooks: [{ type: "command" as const, command: briefHookCommand(checker), timeout: BRIEF_HOOK_TIMEOUT_S }] }];
        const run = (matcher?: string) => ({ ...(matcher ? { matcher } : {}), hooks: [{ type: "command" as const, command: runHookCommand(checker, 'claude'), timeout: BRIEF_HOOK_TIMEOUT_S }] });
        hooks.SessionStart = [run('clear|compact|fork')]; // a new session is briefed at its first prompt
        hooks.SubagentStart = [run()];
        // What a person is asked and answers in Claude Code's own prompts, before and after.
        hooks.PostToolUse.push(run('AskUserQuestion|ExitPlanMode'));
        preToolUse.push(run('AskUserQuestion'));
        // The DLP hook already runs before every tool and briefs too; without it, an edit hook of its own.
        if (!dlp) preToolUse.push({ matcher: "Write|Edit|MultiEdit", hooks: [{ type: "command" as const, command: briefHookCommand(checker, 'brief-file'), timeout: BRIEF_HOOK_TIMEOUT_S }] });
    }

    const settings = { hooks };

    return [{
        path: '.claude/settings.json',
        content: jsonText(settings),
        description: dlp
            ? 'Claude Code hooks — PostToolUse quality checks, Stop review before done, push gate, PreToolUse DLP credential warnings'
            : 'Claude Code hooks — PostToolUse quality checks, Stop review before done, push gate',
    }];
}
