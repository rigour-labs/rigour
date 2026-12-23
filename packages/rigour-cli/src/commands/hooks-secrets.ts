/** The secret check: credentials in what an agent is about to write or run, or in a prompt, told before it happens. */
import {
    createDLPAuditEntry, formatDLPAlert, recordHookPayload, scanInputForCredentials, writeDLPBlockManifest,
} from '@rigour-labs/core';
import { fileBriefingContext } from './brief.js';
import { hookCliVersion } from './hook-cli.js';
import { hookStdin } from './hook-input.js';
import { logStudioEvent } from './hooks-log.js';
import { extractCursorPromptText, isCursorHookPayload, toolInputText } from './hooks-payload.js';
import { loadHookConfig } from './hooks-stop.js';
import type { HooksCheckOptions } from './hooks-types.js';

/** Detection types whose format only a real secret has: a key from a provider's own format, or a private key. */
const SECRET_FORMAT_TYPES = new Set(['private_key', 'private_key_full', 'gcp_service_account']);

/**
 * What Claude Code is told before a tool call carrying credentials. A credential in a real secret's format the scan
 * still rates a block denies the call (these are never learned away as false positives), with the reason Claude is shown. Anything else
 * it found is a warning Claude sees beside the tool result; a hook that exits 0 has its stderr shown to no one.
 */
function claudeToolDecision(detections: any[]): { deny?: string; warning?: string } {
    const line = (d: any) => `[${d.type}] ${d.description}${d.match ? ` (${d.match})` : ''} → ${d.recommendation}`;
    const secrets = detections.filter(d => d.decision === 'block' && (SECRET_FORMAT_TYPES.has(d.type) || d.reason_codes?.includes('provider_pattern')));
    if (secrets.length) {
        return { deny: `Rigour: this would write ${secrets.length === 1 ? 'a credential' : `${secrets.length} credentials`} in a real secret's format:\n${secrets.map(line).join('\n')}\nRead it from an environment variable or a secrets file instead. For a test value, build it at run time so no key-shaped literal is written.` };
    }
    const seen = detections.filter(d => d.decision !== 'allow');
    return seen.length ? { warning: `Rigour: possible credential${seen.length === 1 ? '' : 's'} in this tool call, not blocked:\n${seen.map(line).join('\n')}` } : {};
}

/** `hooks check --mode dlp`: scans the text for credentials and answers in the calling agent's format. */
export async function secretCheck(cwd: string, options: HooksCheckOptions): Promise<void> {
    let rawInput = options.stdin
        ? await hookStdin()
        : (options.files ?? ''); // Reuse files param as text in DLP mode

    if (!rawInput) {
        process.stdout.write(JSON.stringify({ continue: true }));
        return;
    }

    // Parse Cursor's structured payload to extract prompt text
    let textToScan = rawInput;
    let cursorMode = false;
    let toolPayload: any;
    try {
        const payload = JSON.parse(rawInput);
        toolPayload = payload;
        // Claude Code's PreToolUse hook sees every agent tool call: record it so
        // Studio's context savings are observed, not assumed.
        recordHookPayload(payload, cwd);
        if (isCursorHookPayload(payload)) {
            cursorMode = true;
            textToScan = extractCursorPromptText(payload);
        } else if (payload && typeof payload.tool_input === 'object') {
            // What the tool will receive, decoded: in the JSON envelope a quote is `\"`, so `password = "…"` never matched.
            textToScan = toolInputText(payload.tool_input) || rawInput;
        }
    } catch {
        // Not JSON — scan raw text as-is
    }

    if (!textToScan) {
        process.stdout.write(JSON.stringify(cursorMode ? { continue: true } : { status: 'clean', detections: [], duration_ms: 0, scanned_length: 0 }));
        return;
    }

    // The team's switch for secrets in plain assignments (gates.security.secret_assignments), as the review reads it.
    const secretAssignments = await loadHookConfig(cwd).then(c => c.gates.security?.secret_assignments, () => undefined);
    const result = scanInputForCredentials(textToScan, {
        enabled: true,
        block_on_detection: options.block ?? false,
        cwd,
        use_learned_feedback: true,
        ...(secretAssignments === false ? { secret_assignments: false } : {}),
    });

    const messages = result.detections
        .map((d: any) => `[${d.type}] ${d.description} → ${d.recommendation}`)
        .join('\n');
    const allowCommand = `npx --yes @rigour-labs/cli@${hookCliVersion()} hooks check --dlp-allow-last`;

    // Return Cursor-compatible format if detected as Cursor hook
    if (cursorMode) {
        if (result.status === 'blocked') {
            process.stdout.write(JSON.stringify({
                continue: false,
                user_message: `🛑 Rigour DLP: ${result.detections.length} credential(s) detected in your prompt:\n${messages}\n\nReplace with environment variable references before submitting.\n\nIf this is a false positive, run: ${allowCommand}`,
            }));
        } else if (result.status === 'warning') {
            process.stdout.write(JSON.stringify({
                continue: true,
                user_message: `⚠️ Rigour DLP warning: ${result.detections.length} possible credential(s) detected:\n${messages}`,
            }));
        } else {
            process.stdout.write(JSON.stringify({ continue: true }));
        }
    } else {
        // The first edit of a file in a session: the team's word on it rides on this same hook's answer.
        const briefing = options.brief && /^(Write|Edit|MultiEdit)$/.test(String(toolPayload?.tool_name ?? '')) ? await fileBriefingContext(toolPayload, cwd).catch(() => '') : '';
        const decision = toolPayload?.hook_event_name === 'PreToolUse' ? claudeToolDecision(result.detections) : undefined;
        const context = [decision?.warning, briefing].filter(Boolean).join('\n\n');
        const hookSpecificOutput = decision?.deny
            ? { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: decision.deny }
            : context ? { hookEventName: 'PreToolUse', additionalContext: context } : undefined;
        process.stdout.write(JSON.stringify(hookSpecificOutput ? { ...result, hookSpecificOutput } : result));
    }

    if (result.status !== 'clean') {
        process.stderr.write('\n' + formatDLPAlert(result) + '\n');

        // Audit trail
        try {
            const auditEntry = createDLPAuditEntry(result, {
                agent: options.agent ?? 'hook',
            });
            await logStudioEvent(cwd, auditEntry);
        } catch {
            // Silent
        }

        try {
            await writeDLPBlockManifest(cwd, result.detections, textToScan);
        } catch {
            // best-effort
        }

        if (result.status === 'blocked') {
            process.exitCode = 2;
        }
    }
}
