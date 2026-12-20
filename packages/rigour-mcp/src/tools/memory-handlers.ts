/**
 * Memory Persistence Tool Handlers
 *
 * Handlers for: rigour_remember, rigour_forget (rigour_recall is in memory-recall.ts)
 *
 * Three scopes: `repo` (memory.json in this checkout's local state, inside its git directory), `user`
 * (~/.rigour/memory.json, every repository) and `team` (stored for the repo and
 * shared as a team lesson candidate; teammates' agents receive it once a
 * person promotes it).
 *
 * DLP enforcement: rigour_remember scans BOTH key and value for
 * credentials before persisting. Blocked if secrets detected.
 *
 * @since v2.17.0 — extracted from monolithic index.ts
 * @since v4.2.0  — DLP gate on memory persistence
 */
import { loadMemory, saveMemory, USER_MEMORY_OFF, userMemoryEnabled, type LocalMemoryScope } from '../utils/config.js';
import {
    scanInputForCredentials,
    formatDLPAlert,
    createDLPAuditEntry,
    loadTeamConfiguration,
    shareMemoryLesson,
    addToTeamList,
    originOf,
    syncTeamOutbox,
    teamSendStateOf,
} from '@rigour-labs/core';
import {
    loadPatternIndex,
    getDefaultIndexPath,
} from '@rigour-labs/core/pattern-index';
import { buildTelemetryMeta, type GuidanceMeta, type ToolResult } from '../utils/context-telemetry.js';
import { appendContextFooter } from '../utils/context-footer.js';
import fs from 'fs-extra';
import path from 'path';
import { localStatePath } from '@rigour-labs/core';

/**
 * Append a DLP audit event to the checkout's event log (events.jsonl in its local state)
 */
export async function appendDLPAudit(cwd: string, entry: Record<string, unknown>): Promise<void> {
    try {
        const eventsPath = localStatePath(cwd, 'events.jsonl');
        await fs.ensureDir(path.dirname(eventsPath));
        await fs.appendFile(eventsPath, JSON.stringify(entry) + '\n');
    } catch {
        // Audit logging is best-effort, never block on failure
    }
}

/**
 * Deep-scan a value: if JSON, extract all nested string values and scan each.
 * Catches agents serializing credentials as JSON to bypass flat-text scanning.
 */
function deepScanValue(key: string, value: string): string {
    const texts = [key, value];
    try {
        const parsed = JSON.parse(value);
        extractStrings(parsed, texts);
    } catch { /* not JSON — flat scan is sufficient */ }
    return texts.join('\n');
}

function extractStrings(obj: unknown, out: string[]): void {
    if (typeof obj === 'string' && obj.length >= 8) out.push(obj);
    else if (Array.isArray(obj)) obj.forEach(v => extractStrings(v, out));
    else if (obj && typeof obj === 'object') {
        for (const v of Object.values(obj)) extractStrings(v, out);
    }
}

export async function getIndexHealthBlock(cwd: string): Promise<string> {
    const indexPath = getDefaultIndexPath(cwd);
    const index = await loadPatternIndex(indexPath);
    if (!index) {
        return '\n\n📊 Pattern Index: NOT FOUND — call rigour_index to enable scope optimization and reinvention detection.';
    }
    return `\n\n📊 Pattern Index: ${index.stats.totalPatterns} patterns across ${index.stats.totalFiles} files (updated ${index.lastUpdated}).`;
}

export function wrapRecallResult(
    text: string,
    candidateText: string,
    cacheStatus: 'exact-hit' | 'semantic-hit' | 'miss',
    deduplicatedTokens = 0,
    guidance?: GuidanceMeta,
): ToolResult {
    const telemetry = buildTelemetryMeta({
        candidateText,
        returnedText: text,
        cacheStatus,
        deduplicatedTokens,
    });
    return {
        content: [{
            type: 'text',
            text: appendContextFooter(text, telemetry, 'rigour_context_scope("your task")'),
        }],
        _telemetry: telemetry,
        _guidance: guidance,
    };
}

export type MemoryScope = LocalMemoryScope | 'team';

export async function handleRemember(cwd: string, key: string, value: string, scope: MemoryScope = 'repo'): Promise<ToolResult> {
    // Fallback: if key is missing but value exists, auto-generate a key
    if (!key && value) {
        key = value.slice(0, 40).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'convention';
    }
    // If value is missing but key exists, something is wrong
    if (!value) {
        return {
            content: [{
                type: "text",
                text: `ERROR: Missing 'value' parameter. Call rigour_remember with both 'key' (short identifier) and 'value' (the instruction text to persist).`,
            }],
        };
    }

    if (scope === 'user' && !userMemoryEnabled()) return { content: [{ type: "text", text: `MEMORY NOT STORED: ${USER_MEMORY_OFF}` }] };

    // ── DLP Gate: deep-scan key + value (including JSON interiors) ──
    const textToScan = deepScanValue(key, value);
    const dlpResult = scanInputForCredentials(textToScan);

    if (dlpResult.status === 'blocked') {
        // Log the blocked attempt
        const auditEntry = createDLPAuditEntry(dlpResult, {
            agent: 'rigour_remember',
            userId: key,
        });
        await appendDLPAudit(cwd, { ...auditEntry, memory_key: key });

        const alert = formatDLPAlert(dlpResult);
        return {
            content: [{
                type: "text",
                text: `🛑 MEMORY BLOCKED — credentials detected in value for key "${key}".\n\n${alert}\n\nRigour prevented storing secrets in persistent memory. Use environment variables instead.`,
            }],
        };
    }

    // Clean — proceed with storage. A team memory is kept for this repository too.
    const local: LocalMemoryScope = scope === 'user' ? 'user' : 'repo';
    const store = await loadMemory(cwd, local);
    store.memories[key] = { value, timestamp: new Date().toISOString() };
    await saveMemory(cwd, store, local);
    await appendDLPAudit(cwd, { type: 'memory_stored', key, scope, timestamp: new Date().toISOString() });
    const sharing = scope === 'team' ? await shareWithTeam(cwd, key, value) : '';

    // If there were warnings (non-blocking), include them
    if (dlpResult.status === 'warning') {
        const alert = formatDLPAlert(dlpResult);
        return {
            content: [{
                type: "text",
                text: `MEMORY STORED: "${key}" has been saved (with warnings).${sharing}\n\n${alert}\n\nStored value: ${value}`,
            }],
        };
    }

    return {
        content: [{
            type: "text",
            text: `MEMORY STORED: "${key}" has been saved ${scope === 'user' ? 'for all your repositories' : 'for this repository'}.${sharing}\n\nStored value: ${value}`,
        }],
    };
}

/** Share as a team lesson candidate and say what happens next. */
async function shareWithTeam(cwd: string, key: string, value: string): Promise<string> {
    const lessonId = await shareMemoryLesson(cwd, key, value);
    if (!lessonId) return '\nNot shared: the local knowledge store is unavailable.';
    const config = await loadTeamConfiguration();
    if (!config) {
        return '\nKept as a team candidate on this machine; it is shared once team mode is configured (rigour team configure).';
    }
    const origin = await originOf(cwd);
    if (!origin) return '\nKept as a team candidate on this machine; this repository has no origin remote, so it cannot be in the team\'s list and is not sent.';
    const add = addToTeamList(origin, config);
    if (add) return `\nKept as a team candidate on this machine; it is sent once this repository is in the team's list: ${add}`;
    return sentNow(cwd, lessonId);
}

/** How long a team save waits for its sync, so the agent learns whether the team database has the candidate. */
const SEND_WAIT_MS = 8_000;

/**
 * Sends the queue now and says what happened, so an agent never reports a candidate as shared that only this machine
 * holds (a cloud agent's clone is discarded after its run): sent, still being sent, or not sent and why.
 */
async function sentNow(cwd: string, lessonId: string): Promise<string> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), SEND_WAIT_MS); });
    const sync = syncTeamOutbox({ cwd }).then(result => ({ result }), (error: unknown) => ({ error }));
    try {
        const outcome = await Promise.race([sync, late]);
        if (outcome === 'late') return "\nNOT SENT YET: saved as a team candidate on this machine; the team database had not confirmed it when this answered. A sync still running here may finish it; on a clone that is about to be discarded, run rigour team sync and check it says sent.";
        // What happened to this candidate is in its own queue entry: a sync can throw after sending it (a later item, the pull).
        const sent = await teamSendStateOf(lessonId);
        if (sent.state === 'sent') return "\nSent to the team database as a candidate. Teammates' agents receive it once an sme or owner shares it from Studio (Memory).";
        if (sent.state === 'in the team database') return "\nAlready shared with the team: it is in the team database, and teammates' agents receive it.";
        if ('error' in outcome) {
            const reason = String(outcome.error instanceof Error ? outcome.error.message : outcome.error).split('\n')[0].trim().slice(0, 200);
            return `\nNOT SENT: saved as a team candidate on this machine only; the sync failed (${reason}). It is sent with the next sync that succeeds; a clone that is about to be discarded loses it.`;
        }
        if (sent.state === 'held') return `\nKept as a team candidate on this machine, held: ${sent.reason ?? 'not sent yet'}.`;
        if (sent.state === 'not sent') return `\nNOT SENT: the team database did not take this candidate (${sent.reason ?? 'no reason given'}).`;
        return "\nSaved as a team candidate on this machine; it waits for the next sync (rigour team sync sends it now).";
    } finally {
        clearTimeout(timer);
    }
}

export async function handleForget(cwd: string, key: string, scope: LocalMemoryScope = 'repo'): Promise<ToolResult> {
    if (scope === 'user' && !userMemoryEnabled()) return { content: [{ type: "text", text: `NOTHING FORGOTTEN: ${USER_MEMORY_OFF}` }] };
    const store = await loadMemory(cwd, scope);
    if (!store.memories[key]) {
        return { content: [{ type: "text", text: `NO MEMORY FOUND for key "${key}" in ${scope} memory. Nothing to forget.` }] };
    }
    delete store.memories[key];
    await saveMemory(cwd, store, scope);
    return { content: [{ type: "text", text: `MEMORY DELETED: "${key}" has been removed from ${scope} memory.` }] };
}
