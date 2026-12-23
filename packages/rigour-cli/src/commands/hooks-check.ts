/** `rigour hooks check`: what an agent just wrote, checked in the repository each file belongs to. */
import { randomUUID } from 'crypto';
import {
    allowLastDLPBlock, appendTaskEvent, countUsage, recordAgentWrites, recordInteractionEvidence, recordSessionBaseline, updateAutomaticIndexForFiles,
} from '@rigour-labs/core';
import type { HookCheckerResult } from '@rigour-labs/core';
import { hookProfileConflict } from '@rigour-labs/core/profile';
import { hookStdin } from './hook-input.js';
import { checkRepositories, foreignShellWrites, recordEditCatches } from './hooks-check-repos.js';
import { logStudioEvent } from './hooks-log.js';
import { isCursorHookPayload, parseStdinFiles } from './hooks-payload.js';
import { repositoryOf } from './hooks-push.js';
import { secretCheck } from './hooks-secrets.js';
import { loadHookConfig } from './hooks-stop.js';
import type { HooksCheckOptions } from './hooks-types.js';
import { REPORT_ONLY_PREFIX, reportOnly } from './report-only.js';
import { filesWrittenSince, toolCallId } from './shell-writes.js';

export async function hooksCheckCommand(cwd: string, options: HooksCheckOptions = {}): Promise<void> {
    // ── Learn from last DLP false positive (hook feedback loop) ──
    if (options.dlpAllowLast) {
        const count = await allowLastDLPBlock(cwd, 'hook');
        process.stdout.write(JSON.stringify({ learned: count, message: `Recorded ${count} detection(s) as false positives` }));
        return;
    }

    if (options.mode === 'dlp') return secretCheck(cwd, options);

    // ── Standard Mode: Check files ───────────────────────────
    const timeout = options.timeout ? Number(options.timeout) : 5000;
    let rawStdin = '';
    let cursorMode = false;

    let hookSession: string | undefined;
    let hookEvent: unknown;
    let shellWrites: string[] | undefined;
    if (options.stdin) {
        rawStdin = await hookStdin();
        // Detect Cursor/IDE hook payload format
        try {
            const payload = JSON.parse(rawStdin);
            if (isCursorHookPayload(payload) || typeof payload.new_content === 'string') {
                cursorMode = true;
            }
            hookEvent = payload.hook_event_name;
            if (typeof payload.cwd === 'string' && payload.cwd) cwd = payload.cwd; // the agent's directory, as bin.ts chose the profile by
            // The session's first edit fixes the commit its stop review starts from (hooks-stop.ts).
            const session = payload.session_id || payload.conversation_id;
            if (typeof session === 'string') {
                if (!hookProfileConflict(cwd)) recordSessionBaseline(cwd, session); // never into another profile's home
                hookSession = session;
            }
            // A shell call: the files it wrote, found from the working tree, not the command (shell-writes.ts).
            if (payload.tool_name === 'Bash') {
                const repo = repositoryOf(typeof payload.cwd === 'string' ? payload.cwd : cwd);
                const call = toolCallId(payload);
                const foreign = repo ? hookProfileConflict(repo) : null; // what the call wrote is recorded in that profile's home
                shellWrites = repo && foreign ? foreignShellWrites(repo, call) : repo && call ? filesWrittenSince(repo, call) ?? [] : [];
            }
        } catch (parseErr: any) {
            // Not valid JSON — log for debugging (stderr only, stdout must stay clean)
            process.stderr.write(`[rigour-hook-debug] stdin JSON parse failed: ${parseErr?.message?.slice(0, 100)}\n`);
        }
    }

    // A shell call that wrote nothing: nothing to check, and nothing to say.
    if (shellWrites && shellWrites.length === 0) return;
    const files = shellWrites ?? (options.stdin
        ? parseStdinFiles(rawStdin)
        : (options.files ?? '').split(',').map(f => f.trim()).filter(Boolean));

    if (files.length === 0) {
        // The old edit hook passes "$TOOL_INPUT_file_path", which the agent never sets: an empty --files. Say so on every
        // edit, with a non-zero exit the agent shows the person, until it is migrated; it never blocks the edit.
        if (!options.stdin && options.files !== undefined) {
            process.stderr.write('[rigour] This edit hook is the old form: it passes a variable the agent never sets, so no edit is checked. Run: rigour setup\n');
            process.exitCode = 1;
        } else if (!cursorMode) process.stderr.write('[rigour] hooks check: no file in the hook input, nothing checked\n');
        // Nothing was checked: never report pass, or a hook wired to the wrong input looks healthy.
        process.stdout.write(JSON.stringify(cursorMode ? { continue: true } : { status: 'skipped', reason: 'no files', failures: [], duration_ms: 0 }));
        return;
    }

    const agentId = options.agent || process.env.RIGOUR_AGENT_ID;
    const runs = await checkRepositories(cwd, files, { timeout_ms: Number.isFinite(timeout) ? timeout : 5000, ...(agentId ? { agentId } : {}) });
    for (const run of runs) if (run.foreign) process.stderr.write(`[rigour] ${run.files.join(', ')}: only checked for credentials and protected paths. ${run.foreign}\n`);
    const result = mergeHookResults(runs.map(r => r.result));
    // A team's first week: the findings are said, and the edit goes through (report-only.ts).
    // Each repository's own switch: one in its first week reports, another repository's failure still blocks.
    const reporting = new Set((await Promise.all(runs.map(async run => (reportOnly(run.root, await loadHookConfig(run.root).catch(() => undefined)) ? run.root : '')))).filter(Boolean));
    const blocks = (run: { root: string; result: HookCheckerResult }) => !!options.block && run.result.status === 'fail' && !reporting.has(run.root);
    const blocking = runs.some(blocks);

    const counted = { agent: cursorMode ? 'cursor' : agentId };
    countUsage('hook_check', 1, counted);
    for (const run of runs.filter(r => !r.foreign)) for (const failure of run.result.failures) countUsage(`hook_finding:${failure.gate}`, 1, counted); // never another profile's
    await Promise.allSettled(runs.filter(run => !run.foreign).flatMap(({ root, files: repoFiles, result: repoResult }) => {
        const requestId = randomUUID();
        const outcome = repoResult.status === 'pass' ? 'success' : repoResult.status === 'fail' ? 'rejected' : 'error';
        return [
            Promise.resolve().then(() => recordAgentWrites(root, repoFiles)), // as the agent left them: a person's later change is a lesson
            Promise.resolve().then(() => appendTaskEvent(root, { kind: 'edit-check', ...(hookSession ? { session: hookSession } : {}), ...(agentId || cursorMode ? { agent: agentId || 'cursor' } : {}), files: repoFiles, findings: repoResult.failures.length, status: repoResult.status })),
            updateAutomaticIndexForFiles(root, repoFiles),
            recordEditCatches(root, repoResult, repoFiles),
            recordInteractionEvidence(root, {
                tool: 'rigour_hooks_check', requestId, phase: 'response', outcome,
                deterministic: repoResult.status === 'pass', agentId,
                files: repoFiles, summary: `${repoResult.failures.length} finding(s)`,
            }),
            logStudioEvent(root, {
                type: 'hook_check', requestId, outcome, status: repoResult.status, agentId,
                // Only a --block hook stops the edit; without it (or in report-only) the findings are reported and the agent carries on.
                blocked: blocks({ root, result: repoResult }),
                files: repoFiles, summary: `${repoFiles.length} file(s), ${repoResult.failures.length} finding(s)`,
                findings: repoResult.failures.slice(0, 10).map(f => ({ gate: f.gate, file: f.file, line: f.line, message: f.message, severity: f.severity })),
            }),
        ];
    }));

    // Return Cursor-compatible format if detected as Cursor hook
    if (cursorMode) {
        if (result.status === 'fail') {
            const messages = result.failures
                .map(f => {
                    const loc = f.line ? `:${f.line}` : '';
                    return `[${f.gate}] ${f.file}${loc}: ${f.message}`;
                })
                .join('\n');
            process.stdout.write(JSON.stringify({
                continue: !blocking, // block mode = stop, otherwise warn
                user_message: `⚠️ Rigour: ${result.failures.length} issue(s) found:\n${messages}`,
            }));
        } else {
            process.stdout.write(JSON.stringify({ continue: true }));
        }
    } else {
        // A write the database will reject, while it is a note: told to Claude Code beside the edit, never blocking it.
        const warning = hookEvent === 'PostToolUse' ? writeContractWarning(result.notes ?? []) : '';
        process.stdout.write(JSON.stringify(warning ? { ...result, hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: warning } } : result));
    }

    // What the file already had before this change: said, never blocking.
    for (const note of result.notes ?? []) process.stderr.write(`[rigour/${note.gate}] note: ${note.file}${note.line ? `:${note.line}` : ''}: ${note.message}\n`);
    for (const line of result.info ?? []) process.stderr.write(`[rigour] info: ${line}\n`);
    if (result.status === 'fail') {
        for (const failure of result.failures) {
            const loc = failure.line ? `:${failure.line}` : '';
            process.stderr.write(`[rigour/${failure.gate}] ${failure.file}${loc}: ${failure.message}\n`);
        }
        if (blocking) process.exitCode = 2;
        else if (options.block) process.stderr.write(`${reportOnlyEditNote(result.failures)}\n`);
    }
}

/**
 * What a report-only edit check says: the edit was not blocked. A credential among the findings is not let through for
 * good: the push gate still refuses a push that adds one, so the agent is told to take it out now, not that nothing is.
 */
function reportOnlyEditNote(failures: HookCheckerResult['failures']): string {
    // A vendor's key format (core hooks/checker.ts `checkVendorKeys`: "<kind> in code"), not a guess from a variable's name.
    const credential = failures.some(f => f.gate === 'security-patterns' && / in code$/.test(f.message));
    const note = `${REPORT_ONLY_PREFIX} the edit would have been blocked for the above.`;
    return credential ? `${note} A credential is still refused at push, in report-only too: remove it before you commit.` : note;
}

/** The write-contract notes, as the warning the agent is given; empty when there are none. */
function writeContractWarning(notes: HookCheckerResult['failures']): string {
    const lines = notes.filter(note => note.gate === 'write-contract').map(note => `- ${note.file}${note.line ? `:${note.line}` : ''}: ${note.message}`);
    return lines.length ? `Rigour (not blocked): the repository's migrations say the database will reject these writes.\n${lines.join('\n')}` : '';
}

/** One verdict for a hook call that checked files in several repositories. */
function mergeHookResults(results: HookCheckerResult[]): HookCheckerResult {
    const failures = results.flatMap(r => r.failures);
    const notes = results.flatMap(r => r.notes ?? []);
    const info = results.flatMap(r => r.info ?? []);
    const status = results.some(r => r.status === 'error') ? 'error' : failures.length > 0 ? 'fail' : 'pass';
    return { status, failures, ...(notes.length ? { notes } : {}), ...(info.length ? { info } : {}), duration_ms: Math.max(0, ...results.map(r => r.duration_ms)) };
}
