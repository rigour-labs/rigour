/**
 * The edit check itself, whichever agent wrote the files and whatever it is told afterwards: each file checked in the
 * repository it belongs to, and what was found recorded there.
 */
import { randomUUID } from 'crypto';
import {
    appendTaskEvent, countUsage, indexEditedFiles, loadCountedConfig, looserNotes, recordAfterAgentCommit, recordAgentWrites, recordInteractionEvidence,
} from '@rigour-labs/core';
import type { HookCheckerResult } from '@rigour-labs/core';
import { hookProfileConflict } from '@rigour-labs/core/profile';
import { checkRepositories, foreignShellWrites, recordEditCatches, type RepoCheck } from './hooks-check-repos.js';
import { logStudioEvent } from './hooks-log.js';
import { isCommit, repositoriesOf } from './hooks-push.js';
import { loadHookConfig } from './hooks-stop.js';
import { REPORT_ONLY_PREFIX, reportOnly } from './report-only.js';
import { filesWrittenSince, leftRunning, toolCallId } from './shell-writes.js';

const DEFAULT_TIMEOUT_MS = 5000;

export interface CheckOptions {
    /** A failure is the agent's to fix before it goes on. */
    block?: boolean;
    timeout?: number;
    session?: string;
    /** The id an agent works under (RIGOUR_AGENT_ID, --agent): its registered files are checked too. */
    agentId?: string;
    /** The agent's name for the record. */
    agent?: string;
}

/** The files a shell call wrote, found from the working tree, not the command (shell-writes.ts). A commit among them is recorded as the agent's. */
export function shellWritesOf(payload: { cwd?: unknown; tool_use_id?: unknown; session_id?: unknown }, cwd: string, input: Record<string, unknown> | undefined): string[] {
    const command = String(input?.command ?? '');
    const call = toolCallId(payload);
    return repositoriesOf(typeof payload.cwd === 'string' ? payload.cwd : cwd, command).flatMap(repo => {
        if (hookProfileConflict(repo)) return foreignShellWrites(repo, call); // what the call wrote is recorded in that profile's home
        if (isCommit(command)) recordAfterAgentCommit(repo);
        // Left running, it may write on: its start stays, so what it writes is not taken for a person's (core open-calls.ts).
        return call ? filesWrittenSince(repo, call, leftRunning(input)) ?? [] : [];
    });
}

/**
 * Checks files an agent wrote and records the outcome. `blocking`: the agent is to fix it before going on; `beside`: what
 * it should know beside the edit and that never blocks it.
 */
export async function checkWritten(cwd: string, files: string[], options: CheckOptions): Promise<{ result: HookCheckerResult; blocking: boolean; beside: string[] }> {
    const { agentId } = options;
    const timeout = Number.isFinite(options.timeout) ? options.timeout! : DEFAULT_TIMEOUT_MS;
    const runs = await checkRepositories(cwd, files, { timeout_ms: timeout, ...(agentId ? { agentId } : {}), ...(options.session ? { session: options.session } : {}) });
    for (const run of runs) if (run.foreign) process.stderr.write(`[rigour] ${run.files.join(', ')}: only checked for credentials and protected paths. ${run.foreign}\n`);
    // A team's first week: the findings are said, and the edit goes through (report-only.ts).
    // Each repository's own switch: one in its first week reports, another repository's failure still blocks.
    const reporting = new Set((await Promise.all(runs.map(async run => (reportOnly(run.root, await loadHookConfig(run.root).catch(() => undefined)) ? run.root : '')))).filter(Boolean));
    const blocks = (run: RepoCheck) => !!options.block && run.result.status === 'fail' && !reporting.has(run.root);
    const counted = { agent: options.agent ?? agentId };
    countUsage('hook_check', 1, counted);
    const own = runs.filter(run => !run.foreign);
    for (const run of own) for (const failure of run.result.failures) countUsage(`hook_finding:${failure.gate}`, 1, counted); // never another profile's
    await Promise.allSettled(own.flatMap(run => recordCheck(run, blocks(run), options)));
    const result = mergeHookResults(runs.map(r => r.result));
    const beside = [writeContractWarning(result.notes ?? []), claimWarning(result.notes ?? []), ...own.flatMap(run => looserHere(run.root))].filter(Boolean);
    return { result, blocking: runs.some(blocks), beside };
}

/** Every record one repository's check leaves, each on its own: one that fails stops none of the others. */
function recordCheck({ root, files, result }: RepoCheck, blocked: boolean, { agentId, agent, session }: CheckOptions): Array<Promise<unknown>> {
    const requestId = randomUUID();
    const outcome = result.status === 'pass' ? 'success' : result.status === 'fail' ? 'rejected' : 'error';
    const named = agentId || agent;
    return [
        Promise.resolve().then(() => recordAgentWrites(root, files)), // as the agent left them: a person's later change is a lesson
        Promise.resolve().then(() => appendTaskEvent(root, { kind: 'edit-check', ...(session ? { session } : {}), ...(named ? { agent: named } : {}), files, findings: result.failures.length, status: result.status })),
        indexEditedFiles(root, files),
        recordEditCatches(root, result, files),
        recordInteractionEvidence(root, {
            tool: 'rigour_hooks_check', requestId, phase: 'response', outcome,
            deterministic: result.status === 'pass', agentId,
            files, summary: `${result.failures.length} finding(s)`,
        }),
        logStudioEvent(root, {
            type: 'hook_check', requestId, outcome, status: result.status, agentId,
            // Only a --block hook stops the edit; without it (or in report-only) the findings are reported and the agent carries on.
            blocked,
            files, summary: `${files.length} file(s), ${result.failures.length} finding(s)`,
            findings: result.failures.slice(0, 10).map(f => ({ gate: f.gate, file: f.file, line: f.line, message: f.message, severity: f.severity })),
        }),
    ];
}

/** A finding as an agent reads it. */
export const findingLine = (failure: HookCheckerResult['failures'][number]): string => `[${failure.gate}] ${failure.file}${failure.line ? `:${failure.line}` : ''}: ${failure.message}`;

/**
 * What a report-only edit check says: the edit was not blocked. A credential among the findings is not let through for
 * good: the push gate still refuses a push that adds one, so the agent is told to take it out now, not that nothing is.
 */
export function reportOnlyEditNote(failures: HookCheckerResult['failures']): string {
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

/** A setting this checkout loosens and no person is on record for: told to the agent once, when it edits (core uncounted.ts). */
function looserHere(root: string): string[] {
    try {
        const { looser, changed } = loadCountedConfig(root);
        return looser.length ? looserNotes(root, looser, changed).map(note => `Rigour: ${note}`) : [];
    } catch {
        return [];
    }
}

/** Another agent's claim on a file this edit wrote (core firewall/scope-claims.ts), as the agent is told; empty when nobody holds it. */
function claimWarning(notes: HookCheckerResult['failures']): string {
    const lines = notes.filter(note => note.gate === 'agent-scope').map(note => `- ${note.file}: ${note.message}`);
    return lines.length ? `Rigour (not blocked):\n${lines.join('\n')}` : '';
}

/** One verdict for a hook call that checked files in several repositories. */
function mergeHookResults(results: HookCheckerResult[]): HookCheckerResult {
    const failures = results.flatMap(r => r.failures);
    const notes = results.flatMap(r => r.notes ?? []);
    const info = results.flatMap(r => r.info ?? []);
    const status = results.some(r => r.status === 'error') ? 'error' : failures.length > 0 ? 'fail' : 'pass';
    return { status, failures, ...(notes.length ? { notes } : {}), ...(info.length ? { info } : {}), duration_ms: Math.max(0, ...results.map(r => r.duration_ms)) };
}
