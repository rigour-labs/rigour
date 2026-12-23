/** The secret check: credentials in what an agent is about to write or run, or in a prompt, told before it happens. */
import {
    createDLPAuditEntry, formatDLPAlert, recordHookPayload, scanInputForCredentials, writeDLPBlockManifest,
} from '@rigour-labs/core';
import { readAgentEvent, type AgentEvent } from '../agents/event.js';
import { atMoment, joinSays, type Part } from '../agents/moments.js';
import { partsFor } from '../agents/parts.js';
import { replyTo, type Say } from '../agents/say.js';
import { hookCliVersion } from './hook-cli.js';
import { hookStdin } from './hook-input.js';
import { logStudioEvent } from './hooks-log.js';
import { extractCursorPromptText, isCursorHookPayload, toolInputText } from './hooks-payload.js';
import { loadHookConfig } from './hooks-stop.js';
import type { HooksCheckOptions } from './hooks-types.js';

type Scan = ReturnType<typeof scanInputForCredentials>;

/** Detection types whose format only a real secret has: a key from a provider's own format, or a private key. */
const SECRET_FORMAT_TYPES = new Set(['private_key', 'private_key_full', 'gcp_service_account']);

/**
 * What an agent is told before a tool call carrying credentials. A credential in a real secret's format the scan
 * still rates a block denies the call (these are never learned away as false positives), with the reason the agent is
 * shown. Anything else it found is a warning beside the tool result; a hook that exits 0 has its stderr shown to no one.
 */
function aboutCall(detections: any[]): Say {
    const line = (d: any) => `[${d.type}] ${d.description}${d.match ? ` (${d.match})` : ''} → ${d.recommendation}`;
    const secrets = detections.filter(d => d.decision === 'block' && (SECRET_FORMAT_TYPES.has(d.type) || d.reason_codes?.includes('provider_pattern')));
    if (secrets.length) {
        return { deny: `Rigour: this would write ${secrets.length === 1 ? 'a credential' : `${secrets.length} credentials`} in a real secret's format:\n${secrets.map(line).join('\n')}\nRead it from an environment variable or a secrets file instead. For a test value, build it at run time so no key-shaped literal is written.` };
    }
    const seen = detections.filter(d => d.decision !== 'allow');
    return seen.length ? { context: [`Rigour: possible credential${seen.length === 1 ? '' : 's'} in this tool call, not blocked:\n${seen.map(line).join('\n')}`] } : {};
}

const promptWarning = (detections: any[]): string => `⚠️ Rigour DLP warning: ${detections.length} possible credential(s) detected:\n${detections.map(d => `[${d.type}] ${d.description} → ${d.recommendation}`).join('\n')}`;

async function scan(cwd: string, text: string, block = false): Promise<Scan> {
    // The team's switch for secrets in plain assignments (gates.security.secret_assignments), as the review reads it.
    const secretAssignments = await loadHookConfig(cwd).then(c => c.gates.security?.secret_assignments, () => undefined);
    return scanInputForCredentials(text, {
        enabled: true,
        block_on_detection: block,
        cwd,
        use_learned_feedback: true,
        ...(secretAssignments === false ? { secret_assignments: false } : {}),
    });
}

/** Said on stderr and kept in the audit trail, both best effort. */
async function recordFound(cwd: string, result: Scan, text: string, agent = 'hook'): Promise<void> {
    if (result.status === 'clean') return;
    process.stderr.write('\n' + formatDLPAlert(result) + '\n');
    await logStudioEvent(cwd, createDLPAuditEntry(result, { agent })).catch(() => undefined);
    await writeDLPBlockManifest(cwd, result.detections, text).catch(() => undefined);
}

/** What a call puts in files or runs. Of a patch only what it adds: taking a secret out is never refused. */
function callText(event: AgentEvent): string {
    if (event.moment === 'prompt') return event.prompt ?? '';
    return event.toolName === 'apply_patch' ? event.written : toolInputText(event.input);
}

/** The secret check at a moment: a call that would write a real secret is refused, a prompt that holds one is only said. */
export const secrets: Part = async event => {
    const text = callText(event);
    if (!text) return undefined;
    const result = await scan(event.cwd, text);
    await recordFound(event.cwd, result, text, event.tool);
    if (event.moment !== 'prompt') return aboutCall(result.detections);
    return result.status === 'clean' ? undefined : { notice: promptWarning(result.detections) };
};

/** Everything Rigour does before a tool call, for a payload that names a tool: the secret check first, and, unless it refuses, the parts of the moment. */
async function beforeCall(payload: any, cwd: string, result: Scan, brief: boolean): Promise<object> {
    const event = readAgentEvent(JSON.stringify({ hook_event_name: 'PreToolUse', ...payload }), cwd);
    if (!event || !payload.tool_name || !/^pretooluse$/i.test(event.name)) return result;
    const found = payload.hook_event_name ? aboutCall(result.detections) : {};
    const told = replyTo(event, found.deny ? found : joinSays([found, await atMoment(event, partsFor(brief))]));
    return told ? { ...result, ...JSON.parse(told) } : result;
}

/** Cursor's answer at a prompt: { continue, user_message? }. */
function cursorPromptAnswer(result: Scan): object {
    if (result.status === 'warning') return { continue: true, user_message: promptWarning(result.detections) };
    if (result.status !== 'blocked') return { continue: true };
    const messages = result.detections.map((d: any) => `[${d.type}] ${d.description} → ${d.recommendation}`).join('\n');
    const allowCommand = `npx --yes @rigour-labs/cli@${hookCliVersion()} hooks check --dlp-allow-last`;
    return {
        continue: false,
        user_message: `🛑 Rigour DLP: ${result.detections.length} credential(s) detected in your prompt:\n${messages}\n\nReplace with environment variable references before submitting.\n\nIf this is a false positive, run: ${allowCommand}`,
    };
}

/** What a payload is scanned for; text that is no JSON is scanned as it is. */
function readPayload(raw: string, cwd: string): { payload?: any; cursor: boolean; text: string } {
    let payload: any;
    try {
        payload = JSON.parse(raw);
    } catch {
        return { cursor: false, text: raw };
    }
    // Claude Code's PreToolUse hook sees every agent tool call: record it so Studio's context savings are observed, not assumed.
    recordHookPayload(payload, cwd);
    if (isCursorHookPayload(payload)) return { payload, cursor: true, text: extractCursorPromptText(payload) };
    // What the tool will receive, decoded: in the JSON envelope a quote is `\"`, so `password = "…"` never matched.
    return { payload, cursor: false, text: (payload && typeof payload.tool_input === 'object' && toolInputText(payload.tool_input)) || raw };
}

/** `hooks check --mode dlp`: scans the text for credentials and answers in the calling agent's format. */
export async function secretCheck(cwd: string, options: HooksCheckOptions): Promise<void> {
    // Without --stdin the text itself comes in --files.
    const raw = options.stdin ? await hookStdin() : (options.files ?? '');
    if (!raw) return void process.stdout.write(JSON.stringify({ continue: true }));
    const { payload, cursor, text } = readPayload(raw, cwd);
    if (!text) return void process.stdout.write(JSON.stringify(cursor ? { continue: true } : { status: 'clean', detections: [], duration_ms: 0, scanned_length: 0 }));
    const result = await scan(cwd, text, options.block);
    process.stdout.write(JSON.stringify(cursor ? cursorPromptAnswer(result) : await beforeCall(payload ?? {}, cwd, result, !!options.brief)));
    await recordFound(cwd, result, text, options.agent);
    if (result.status === 'blocked') process.exitCode = 2;
}
