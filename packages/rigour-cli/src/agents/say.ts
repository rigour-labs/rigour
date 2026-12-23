/**
 * What Rigour answers a hook with, in the words each agent's own documentation gives for it. A caller says what it
 * means (refuse, ask the person, tell the agent, tell the person); how each tool carries that is only known here.
 *
 *   - Claude Code: `hookSpecificOutput` with a permission decision and `additionalContext`; `systemMessage` is shown to
 *     the person and not to the agent.
 *   - Codex: the same shape, without `ask`: a refusal says how the person can let it through.
 *   - Cursor: `permission`, `user_message`, `agent_message` and `additional_context` at the top level. Its versions have
 *     dropped `agent_message` on a refusal, so the reason goes in both messages.
 */
import type { AgentEvent } from './event.js';

export interface Say {
    /** The call does not run; the agent reads why. */
    deny?: string;
    /** The person decides in the agent's own permission prompt, where the tool has one; a refusal elsewhere. */
    ask?: string;
    /** Added to what the agent knows. */
    context?: string[];
    /** Shown to the person, and kept from the agent where the tool can keep it. */
    toPerson?: string;
}

/** Claude Code moves a longer string into a file and shows the agent only its start. */
const CONTEXT_MAX = 9_500;
/** The modes in which Claude Code puts a hook's `ask` to the person; in the others nobody would be asked. */
const PERSON_ANSWERS = new Set(['default', 'acceptEdits', 'plan', 'auto']);

/** Whether an `ask` reaches the person at this event. */
export const canAskPerson = (event: AgentEvent): boolean => event.tool === 'claude' && event.name === 'PreToolUse' && PERSON_ANSWERS.has(event.mode ?? '');

const joined = (context?: string[]): string => (context ?? []).filter(Boolean).join('\n\n').slice(0, CONTEXT_MAX);

function cursorReply(event: AgentEvent, say: Say, context: string): Record<string, unknown> {
    const refused = say.deny ?? say.ask;
    if (event.moment === 'prompt') return { continue: true, ...(context ? { additional_context: context } : {}) };
    if (event.name !== 'preToolUse') return context ? { additional_context: context } : {};
    if (refused) return { permission: 'deny', user_message: refused, agent_message: refused, ...(context ? { additional_context: context } : {}) };
    return { permission: 'allow', ...(context ? { additional_context: context } : {}) };
}

/** The hook's stdout; empty when there is nothing to say. */
export function replyTo(event: AgentEvent, say: Say): string {
    const context = joined(say.context);
    if (event.tool === 'cursor') {
        const reply = cursorReply(event, say, context);
        return Object.keys(reply).length ? JSON.stringify(reply) : '';
    }
    const asks = !!say.ask && !say.deny && canAskPerson(event);
    const refused = say.deny ?? (asks ? undefined : say.ask);
    const decision = refused ? { permissionDecision: 'deny', permissionDecisionReason: refused } : asks ? { permissionDecision: 'ask', permissionDecisionReason: say.ask } : {};
    const specific = { ...decision, ...(context ? { additionalContext: context } : {}) };
    const reply = {
        ...(say.toPerson ? { systemMessage: say.toPerson } : {}),
        ...(Object.keys(specific).length ? { hookSpecificOutput: { hookEventName: event.name, ...specific } } : {}),
    };
    return Object.keys(reply).length ? JSON.stringify(reply) : '';
}
