/** What the plan's parts say to the person and to the agent, and what they share: whose plan it is, who is at the keyboard. */
import { changeSession, openQuestions, planInForce, planPlace, planSession, type PlanHere, type Question } from '@rigour-labs/core';
import { hookProfileConflict } from '@rigour-labs/core/profile';
import type { AgentEvent } from './event.js';
import type { Say } from './say.js';

/** The plan in force where the event's file or folder is; undefined for a repository of another profile. */
export function planAt(event: AgentEvent, at = event.cwd): PlanHere | undefined {
    const here = planInForce(at, event.session || undefined);
    return here && !hookProfileConflict(here.top) ? here : undefined;
}

/** What the finish counts its holds under: a new plan starts again, and so does a person's decision (plan-tell.ts). */
export const holdsCounter = (session: string, here: PlanHere): string => `${session}:plan:${here.plan.id}`;

/** A question as the person reads it in the chat, with the code that answers it. Never put into what the agent reads. */
const askLine = (q: Question): string => `Rigour asks: ${q.ask}\n${q.evidence.map(line => `  ${line}`).join('\n')}\nAnswer yes ${q.code} or no ${q.code} here, or in Studio (rigour studio).`;

/** A yes that could not be told from one an agent wrote: the person gives it again, by the code. */
export function askAgain(event: AgentEvent, top: string, questions: Question[]): Say {
    changeSession(top, event.session, session => { session.shown.push(...questions.map(q => q.id)); });
    return {
        context: ['Rigour could not find that yes in this session\'s own record, so nothing has changed yet. The person has been asked to answer once more.'],
        toPerson: [...questions.map(askLine), 'Rigour could not find your answer in this session\'s own record, so it asks once more.'].join('\n\n'),
    };
}

/** The questions about a plan that this chat has not shown the person yet, marked as shown. Cursor has no way to show one to the person alone. */
export function showQuestions(event: AgentEvent): Say | undefined {
    const place = event.tool === 'cursor' || !event.session ? undefined : planPlace(event.cwd);
    if (!place) return undefined;
    const about = openQuestions(place.top).filter(q => (q.kind === 'plan' || q.kind === 'plan-extra') && q.data?.branch === place.branch);
    if (!about.length) return undefined;
    const { shown } = planSession(place.top, event.session);
    const fresh = about.filter(q => !shown.includes(q.id));
    if (!fresh.length) return undefined;
    changeSession(place.top, event.session, session => { session.shown.push(...fresh.map(q => q.id)); });
    return { toPerson: fresh.map(askLine).join('\n\n') };
}
