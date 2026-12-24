/** The approved plan put in front of the agent again: at each prompt, after its context was shortened, and for a helper. */
import { changePlan, changeSession, clearStopAttempts, endIfMerged, planInForce, planReminder, planSession, stepOf, type PlanHere } from '@rigour-labs/core';
import type { AgentEvent } from './event.js';
import { joinSays, type Part } from './moments.js';
import { holdsCounter, planAt, showQuestions } from './plan-say.js';

/** "Approve and clear the context" starts a new session at once: on the main branch the plan goes with it. */
const CLEARED_WITHIN_MS = 2 * 60_000;

/** The step of the file this session edited last. */
function inHand(event: AgentEvent, here: PlanHere): number | undefined {
    if (!event.session) return undefined;
    const last = planSession(here.top, event.session).given.filter(key => key.startsWith(`${here.plan.id}:`)).at(-1);
    return last ? stepOf(here, last.slice(here.plan.id.length + 1))?.id : undefined;
}

/** What a person decided since, said once. */
function news(event: AgentEvent, here: PlanHere): string[] {
    const told = here.plan.news;
    if (!told.length) return told;
    changePlan(here.top, here.branch, plan => { plan.news = plan.news.filter(line => !told.includes(line)); });
    clearStopAttempts(here.top, holdsCounter(event.session, here)); // what they decided is work the finish may hold for again
    return told;
}

export const planAtPrompt: Part = event => {
    const here = planAt(event);
    return joinSays([here ? { context: [...news(event, here), planReminder(here, inHand(event, here))] } : {}, showQuestions(event) ?? {}]);
};

/** A session's start. After its context was shortened or cleared, what it was told about each file is gone too. */
export const planAtStart: Part = event => {
    if (event.source === 'clear') followClear(event);
    const here = planAt(event);
    if (!here || endIfMerged(here) || !event.source || event.source === 'startup') return undefined;
    if (event.session) changeSession(here.top, event.session, session => { session.given = session.given.filter(key => key.includes(':outside:')); });
    return { context: [planReminder(here)] };
};

function followClear(event: AgentEvent): void {
    const here = planInForce(event.cwd);
    if (here?.plan.onMain && event.session && Date.now() - Date.parse(here.plan.at) < CLEARED_WITHIN_MS) changePlan(here.top, here.branch, plan => { plan.session = event.session; });
}

export const planForHelper: Part = event => {
    const here = planAt(event);
    return here ? { context: [planReminder(here)] } : undefined;
};
