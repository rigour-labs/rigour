/**
 * A person's yes given in Claude Code itself: to a plan in plan mode, and to Rigour's own question put through
 * AskUserQuestion. The second counts only when the call held no answer before the person saw it, asked in exactly
 * Rigour's words, with Yes and No to choose from. Either counts only when the session itself made the call
 * (plan-seen.ts): an agent's shell can write a hook's payload.
 */
import { answerQuestion, approvePlan, changePlan, changeSession, openQuestions, personOf, planPlace, planSession, proposePlan, type Question } from '@rigour-labs/core';
import { hookProfileConflict } from '@rigour-labs/core/profile';
import { loadHookConfig } from '../commands/hooks-stop.js';
import { reportOnly } from '../commands/report-only.js';
import type { AgentEvent } from './event.js';
import type { Part } from './moments.js';
import { askAgain } from './plan-say.js';
import { seenInSession } from './plan-seen.js';
import type { Say } from './say.js';

const HOW_TO_LIST = 'As you add or change behaviour, list it with its test: rigour plan behaviours --help. The finish checks the list against the code, and runs each test with and without your change.';

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {});

/** The plan the person approved: plan mode's tool only comes back once they did. A helper's plan is approved by its lead. */
async function planApproved(event: AgentEvent): Promise<Say | undefined> {
    const top = event.helper ? undefined : planPlace(event.cwd)?.top;
    const text = record(event.response).plan ?? event.input.plan;
    if (!top || typeof text !== 'string' || hookProfileConflict(top)) return undefined;
    const soft = await loadHookConfig(top).then(config => reportOnly(top, config), () => false);
    if (!await seenInSession(event)) {
        const put = proposePlan(top, text, soft);
        return 'question' in put ? askAgain(event, top, [put.question]) : undefined;
    }
    const approved = approvePlan(top, text, { by: personOf(top), via: 'chat', soft, ...(event.session ? { session: event.session } : {}) });
    return approved ? { toPerson: approved.tell.join('\n'), context: [HOW_TO_LIST] } : undefined;
}

/** Rigour's questions a call asks word for word, with a plain Yes and No. */
function asksOurs(event: AgentEvent, top: string): Question[] {
    const asked = Array.isArray(event.input.questions) ? event.input.questions.map(record) : [];
    const plain = asked.filter(q => q.multiSelect !== true && Array.isArray(q.options) && q.options.map(o => String(record(o).label).toLowerCase()).sort().join() === 'no,yes').map(q => q.question);
    return openQuestions(top).filter(q => (q.kind === 'plan' || q.kind === 'plan-extra') && plain.includes(q.ask));
}

/** Before the person sees a question of ours: that nobody has answered it yet. */
export const beforeQuestion: Part = event => {
    if (event.toolName !== 'AskUserQuestion' || event.name !== 'PreToolUse' || !event.call || !event.session || event.input.answers !== undefined) return undefined;
    const top = planPlace(event.cwd)?.top;
    const ours = top ? asksOurs(event, top) : [];
    if (top && ours.length) changeSession(top, event.session, session => { session.asked[event.call!] = ours.map(q => q.id); });
    return undefined;
};

async function questionAnswered(event: AgentEvent): Promise<Say | undefined> {
    const top = planPlace(event.cwd)?.top;
    const noted = top && event.call && event.session ? planSession(top, event.session).asked[event.call] : undefined;
    if (!top || !noted) return undefined;
    changeSession(top, event.session, session => { delete session.asked[event.call!]; });
    const ours = asksOurs(event, top).filter(q => noted.includes(q.id));
    if (ours.length && !await seenInSession(event)) return askAgain(event, top, ours);
    const answers = { ...record(event.input.answers), ...record(record(event.response).answers) };
    const did = ours.flatMap(q => {
        const said = String(answers[q.ask] ?? '').trim().toLowerCase();
        if (said !== 'yes' && said !== 'no') return [];
        const { did: done } = answerQuestion(top, q.id, { answer: said, by: personOf(top), via: 'chat' });
        if (q.kind === 'plan' && said === 'yes') changePlan(top, String(q.data?.branch), plan => { plan.session = event.session; });
        return done ? [done] : [];
    });
    return did.length ? { toPerson: `Rigour: ${did.join('\n')}`, context: [`The person answered Rigour's question. ${did.join(' ')}`, HOW_TO_LIST] } : undefined;
}

export const planAsked: Part = event => (event.toolName === 'ExitPlanMode' ? planApproved(event) : questionAnswered(event));
