/**
 * What Rigour does at each moment of an agent's work: a list of parts per moment, run in order, their answers joined
 * into the one reply the hook may give. A feature adds its part here and never touches the hooks themselves.
 */
import type { AgentEvent, Moment } from './event.js';
import type { Say } from './say.js';

/** One feature's word at a moment; nothing when it has none. */
export type Part = (event: AgentEvent) => Say | undefined | Promise<Say | undefined>;

export type Parts = Partial<Record<Moment, Part[]>>;

/** One answer from several: every refusal's reason, the first thing to ask the person, all of the context in order. */
export function joinSays(says: Say[]): Say {
    const lines = (pick: (say: Say) => string | undefined) => says.map(pick).filter(Boolean).join('\n\n');
    const deny = lines(say => say.deny);
    const ask = says.find(say => say.ask)?.ask;
    const context = says.flatMap(say => say.context ?? []);
    const toPerson = lines(say => say.toPerson);
    const notice = lines(say => say.notice);
    return { ...(deny ? { deny } : {}), ...(ask && !deny ? { ask } : {}), ...(context.length ? { context } : {}), ...(toPerson ? { toPerson } : {}), ...(notice ? { notice } : {}) };
}

/**
 * Runs a moment's parts. One that fails says so on stderr and never stops the agent or the other parts. A call one of
 * them refuses does not happen, so those after it are not asked: what they would say once is kept for the next call.
 */
export async function atMoment(event: AgentEvent, parts: Parts): Promise<Say> {
    const says: Say[] = [];
    for (const part of parts[event.moment] ?? []) {
        try {
            const say = await part(event);
            if (say) says.push(say);
            if (say?.deny && (event.moment === 'edit' || event.moment === 'command')) break;
        } catch (error) {
            process.stderr.write(`Rigour (${event.name}): ${error instanceof Error ? error.message : String(error)}\n`);
        }
    }
    return joinSays(says);
}
