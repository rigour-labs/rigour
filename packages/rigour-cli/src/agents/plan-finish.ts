/**
 * The plan at the agent's finish and before its push: what the agent still has to settle holds it, at most as often as
 * the stop review does; what is left then is written to the plan and said to the person. The push of a person at a
 * terminal is never held by a plan: it is theirs.
 */
import { createHash } from 'crypto';
import { agentRunning, changePlan, changeSession, clearStopAttempts, endIfMerged, finishPlan, nextStopAttempt, planInForce, someOf, STOP_MAX_ATTEMPTS, type PlanFinish } from '@rigour-labs/core';
import { hookProfileConflict } from '@rigour-labs/core/profile';
import { holdsCounter } from './plan-say.js';

/** The stop hook is given two minutes in all, and the review runs first. */
const STOP_PROOF_MS = 45_000;
const PUSH_PROOF_MS = 180_000;

const EXAMPLE = '[{"behaviour": "a busy queue is skipped", "step": 1, "where": "src/job.ts:41", "test": "src/job.test.ts::skips when busy", "unchanged": "src/job.test.ts::sends every job"}]';

function toAgent({ here, hold, waiting }: PlanFinish, attempt?: number): string {
    return [
        `The plan a person approved for ${here.branch} ("${here.plan.content.goal}") is not settled: ${hold.length} point(s)${attempt ? ` (attempt ${attempt} of ${STOP_MAX_ATTEMPTS})` : ''}.`,
        ...hold.map(line => `- ${line}`),
        ...(hold.some(line => /your list|"test"|"unchanged"/.test(line)) ? [`List behaviour as JSON, from a file or on stdin: rigour plan behaviours <file>. For example: ${EXAMPLE}. Its step is a number of the plan, or "extra" when no step asks for it: the person decides on those.`] : []),
        ...(waiting.length ? [`${waiting.length} question(s) wait for the person; nothing for you to do about them.`] : []),
    ].join('\n');
}

const MAX_SENTENCES = 12;

/** What the person reads when the agent finishes: only what they may want to act on. */
function toPerson({ here, waiting, finish, size }: PlanFinish, codes = true): string {
    const proven = here.plan.behaviours.filter(b => b.proof?.state === 'proven').length;
    const extras = here.plan.behaviours.filter(b => b.step === 'extra').length;
    const lines = [
        ...(size ? [size] : []),
        ...(here.plan.behaviours.length ? [`${here.plan.behaviours.length} new behaviour(s), ${proven} proven by a test run with and without the change${extras ? `, ${extras} that the plan did not ask for` : ''}.`] : []),
        ...finish.open.map(line => `Open: ${line}`),
        ...waiting.map(q => `Waiting for you: ${q.ask} Answer ${codes ? `yes ${q.code} or no ${q.code}` : 'in Studio (rigour studio) or with rigour answer'}.`),
        ...(finish.notDone.length ? [`Not done yet: ${finish.notDone.join('; ')}`] : []),
        ...(finish.sentences.length ? [`New words people will read: ${someOf(finish.sentences.map(s => `"${s.text}" (${s.file}:${s.line})`), MAX_SENTENCES)}`] : []),
    ];
    return lines.length ? [`Rigour, on the plan for ${here.branch}:`, ...lines, 'All of it: rigour plan show'].join('\n') : '';
}

/** Said to the person once per result, not at every turn's end. */
function onceToPerson(stop: Stop, done: PlanFinish): string {
    const inCursor = stop.tool === 'cursor';
    const text = toPerson(done, !inCursor);
    const said = createHash('sha256').update(text).digest('hex').slice(0, 12);
    if (!text || done.here.plan.finishSaid === said) return '';
    changePlan(done.here.top, done.here.branch, plan => {
        plan.finishSaid = said;
        // Cursor's finish has no line for the person: the agent passes it on at their next message, without the codes that answer for them.
        if (inCursor) plan.news.push(`Tell the person this once, at the start of your reply, in full:\n${text}`);
    });
    if (inCursor) return '';
    if (done.waiting.length) changeSession(done.here.top, stop.session, session => { session.shown.push(...done.waiting.map(q => q.id)); });
    return text;
}

export interface Stop { tool: string; cwd: string; session: string }

/** The review's reply with the plan's part in it, in the tool's own shape. */
function joined(stop: Stop, reply: string, hold: string, person: string): string {
    const said = reply ? JSON.parse(reply) as { reason?: string; followup_message?: string; systemMessage?: string } : {};
    const reasons = [said.reason ?? said.followup_message, hold].filter(Boolean).join('\n\n');
    const told = [said.systemMessage, person].filter(Boolean).join('\n\n');
    if (stop.tool === 'cursor') return reasons ? JSON.stringify({ followup_message: reasons }) : '';
    const out = { ...(reasons ? { decision: 'block', reason: reasons } : {}), ...(told ? { systemMessage: told } : {}) };
    return Object.keys(out).length ? JSON.stringify(out) : '';
}

/** Runs the stop review, then the plan's own finish; without a plan in force the review's reply is all there is. */
export async function planAtStop(stop: Stop, review: () => Promise<string>): Promise<string> {
    const reply = await review();
    try {
        const here = planInForce(stop.cwd, stop.session);
        if (!here || hookProfileConflict(here.top) || endIfMerged(here)) return reply;
        const done = await finishPlan(stop.cwd, { session: stop.session, proofMs: STOP_PROOF_MS });
        if (!done) return reply;
        // Counted with the review's own blocks: the two together never hold an agent longer than one of them would.
        const counter = holdsCounter(stop.session, done.here);
        const held = /"(?:decision|followup_message)":/.test(reply); // a reply may only tell the person something
        const attempt = held || done.hold.length ? nextStopAttempt(done.here.top, counter) : 0;
        if (!attempt) clearStopAttempts(done.here.top, counter);
        if (done.hold.length && attempt <= STOP_MAX_ATTEMPTS) return joined(stop, reply, toAgent(done, attempt), '');
        return joined(stop, reply, '', onceToPerson(stop, done));
    } catch (error) {
        process.stderr.write(`Rigour could not judge the plan at the finish: ${error instanceof Error ? error.message : String(error)}\n`);
        return reply;
    }
}

/**
 * What an approved plan still holds an agent's push for, a line each. A person's own push is told on their terminal,
 * never held. `agent`: the push comes from an agent's own hook, in this session; else from git's, which knows neither.
 */
export async function planAtPush(repo: string, agent?: { session?: string }): Promise<string[]> {
    const here = planInForce(repo, agent?.session);
    // A plan on the main branch holds the session it was approved in, and this may be anybody's push.
    if (!here || (here.plan.onMain && here.plan.session && here.plan.session !== agent?.session)) return [];
    const done = await finishPlan(repo, { proofMs: PUSH_PROOF_MS, ...(agent?.session ? { session: agent.session } : {}) });
    if (!done) return [];
    const held = agent || agentRunning(process.env, true) ? done.hold : [];
    const rest = done.finish.open.filter(line => !held.includes(line));
    if (rest.length) process.stderr.write([`Rigour, on the plan for ${done.here.branch} (not blocking):`, ...rest.map(line => `- ${line}`), ''].join('\n'));
    return held.map(line => `- plan: ${line}`);
}
