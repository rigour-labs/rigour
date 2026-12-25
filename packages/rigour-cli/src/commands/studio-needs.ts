/**
 * What waits for a person in Studio's "Needs you" list beside the open findings, and the plan they approved: the same
 * questions `rigour answer` lists, answered the same way (core person/answer.ts). The code that answers one in a chat
 * and what an answer's effect needs stay here: the page has no use for either.
 */
import { fetchTeamInBackground } from '../agents/team-fetch.js';
import { answerQuestion, openQuestions, planRecord, type Question } from '@rigour-labs/core';
import { decider } from './git-identity.js';
import { mustBeAPersons } from './studio-rules.js';

type ShownQuestion = Pick<Question, 'id' | 'kind' | 'ask' | 'evidence' | 'proposal' | 'at'> & { /** The wording a rule has now. */ old?: string };

export interface ShownPlan {
    goal: string;
    branch: string;
    by: string;
    at: string;
    stops: boolean;
    ended?: string;
    steps: Array<{ id: number; text: string; done: boolean }>;
    files: string[];
    notIncluded: string[];
    added: string[];
    open: string[];
}

export interface StudioNeeds { questions: ShownQuestion[]; plan?: ShownPlan }

/** A plan that ended stays on the page this long. */
const ENDED_SHOWN_MS = 7 * 24 * 60 * 60_000;

function shown({ id, kind, ask, evidence, proposal, at, data }: Question): ShownQuestion {
    const old = kind === 'wording' && typeof data?.old === 'string' ? data.old : undefined;
    return { id, kind, ask, evidence, at, ...(proposal !== undefined ? { proposal } : {}), ...(old !== undefined ? { old } : {}) };
}

function shownPlan(cwd: string, now: Date): ShownPlan | undefined {
    const plan = planRecord(cwd);
    if (!plan || (plan.ended && now.getTime() - Date.parse(plan.ended.at) > ENDED_SHOWN_MS)) return undefined;
    return {
        goal: plan.goal, branch: plan.branch, by: plan.by, at: plan.at, stops: plan.guard === 'on',
        steps: plan.steps.map(({ id, text, done }) => ({ id, text, done })), files: plan.files, notIncluded: plan.notIncluded,
        added: plan.extras.map(extra => extra.file), open: plan.finish?.open ?? [], ...(plan.ended ? { ended: plan.ended.why } : {}),
    };
}

export function studioNeeds(cwd: string, now = new Date()): StudioNeeds {
    const plan = shownPlan(cwd, now);
    return { questions: openQuestions(cwd).map(shown), ...(plan ? { plan } : {}) };
}

/** A person's answer from the page: refused from a Studio an agent started, and without a git email to record it as. */
export function answerFromStudio(cwd: string, body: unknown): { did?: string } {
    mustBeAPersons();
    const { id, answer, reason } = (body ?? {}) as { id?: unknown; answer?: unknown; reason?: unknown };
    if (typeof id !== 'string' || (answer !== 'yes' && answer !== 'no')) throw new Error('A question\'s id and an answer, yes or no, are required.');
    const note = typeof reason === 'string' ? reason.trim() : '';
    const { did, decision } = answerQuestion(cwd, id, { answer, by: decider(cwd), via: 'studio', ...(note ? { note } : {}) });
    if (decision.approvedCorrection || (decision.kind === 'habit' && decision.answer === 'yes')) void fetchTeamInBackground(cwd, 'approved');
    return did ? { did } : {};
}
