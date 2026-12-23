/**
 * What Rigour answers a hook with, in the words each agent's own documentation gives for it. A caller says what it
 * means (refuse, ask the person, tell the agent, tell the person); how each tool carries that is only known here.
 *
 *   - Claude Code: `hookSpecificOutput` with a permission decision and `additionalContext`; `systemMessage` is shown to
 *     the person and not to the agent.
 *   - Codex: the same shape, without `ask`: a refusal says how the person can let it through.
 *     After a call ran nothing can be refused: both read `decision: "block"` with a reason as feedback on it.
 *   - Cursor: `permission`, `user_message`, `agent_message` and `additional_context` at the top level. Its versions have
 *     dropped `agent_message` on a refusal, so the reason goes in both messages.
 */
import type { AgentEvent } from './event.js';

export interface Say {
    /** The call does not run; the agent reads why. After it ran: what the agent must put right. */
    deny?: string;
    /** The person decides in the agent's own permission prompt, where the tool has one; a refusal elsewhere. */
    ask?: string;
    /** Added to what the agent knows. */
    context?: string[];
    /** Shown to the person, and kept from the agent where the tool can keep it. */
    toPerson?: string;
    /** For the person too, and nothing the agent may not read: Cursor's one message at a prompt can reach both. */
    notice?: string;
}

/** Claude Code moves a longer string into a file and shows the agent only its start. */
const CONTEXT_MAX = 9_500;
/** The modes in which Claude Code puts a hook's `ask` to the person; in the others nobody would be asked. */
const PERSON_ANSWERS = new Set(['default', 'acceptEdits', 'plan', 'auto']);

/** Whether an `ask` reaches the person at this event. */
export const canAskPerson = (event: AgentEvent): boolean => event.tool === 'claude' && event.name === 'PreToolUse' && PERSON_ANSWERS.has(event.mode ?? '');

const joined = (context?: string[]): string => (context ?? []).filter(Boolean).join('\n\n').slice(0, CONTEXT_MAX);

/** Moments that follow what they are about. */
const AFTER = new Set(['edited', 'ran', 'asked']);

function cursorReply(event: AgentEvent, say: Say, context: string): Record<string, unknown> {
    const added = context ? { additional_context: context } : {};
    const refused = say.deny ?? say.ask;
    if (event.moment === 'prompt') return { continue: true, ...(say.notice ? { user_message: say.notice } : {}), ...added };
    // Run by a hook written for Claude Code, the event may carry Claude Code's name for it.
    if (!/^pretooluse$/i.test(event.name)) return refused ? { additional_context: joined([refused, context]) } : added;
    if (refused) return { permission: 'deny', user_message: refused, agent_message: refused, ...added };
    // Nothing to say is no answer at all: an "allow" nobody needed could stand in for the person's own.
    return context ? { permission: 'allow', ...added } : {};
}

const text = (reply: Record<string, unknown>): string => (Object.keys(reply).length ? JSON.stringify(reply) : '');

/** Whether a call goes ahead, as Claude Code and Codex read it before it runs. */
function permission(event: AgentEvent, say: Say): Record<string, unknown> {
    if (say.ask && !say.deny && canAskPerson(event)) return { permissionDecision: 'ask', permissionDecisionReason: say.ask };
    const refused = say.deny ?? say.ask;
    return refused ? { permissionDecision: 'deny', permissionDecisionReason: refused } : {};
}

/** The hook's stdout; empty when there is nothing to say. */
export function replyTo(event: AgentEvent, say: Say): string {
    const context = joined(say.context);
    if (event.tool === 'cursor') return text(cursorReply(event, say, context));
    const after = AFTER.has(event.moment);
    const toPerson = joined([say.toPerson ?? '', say.notice ?? '']);
    const wrong = after ? say.deny ?? say.ask : undefined;
    const specific = { ...(after ? {} : permission(event, say)), ...(context ? { additionalContext: context } : {}) };
    return text({
        ...(toPerson ? { systemMessage: toPerson } : {}),
        ...(wrong ? { decision: 'block', reason: wrong } : {}),
        ...(Object.keys(specific).length ? { hookSpecificOutput: { hookEventName: event.name, ...specific } } : {}),
    });
}
