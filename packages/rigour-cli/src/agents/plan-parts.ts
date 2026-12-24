/** What holding the work to an approved plan adds at each moment. Nothing here says a word until a person approves a plan. */
import type { Parts } from './moments.js';
import { beforeQuestion, planAsked } from './plan-asked.js';
import { afterCommand, afterEdit, guardEdit } from './plan-guard.js';
import { planAtPrompt, planAtStart, planForHelper } from './plan-tell.js';

export const PLAN_PARTS: Parts = {
    start: [planAtStart],
    helper: [planForHelper],
    prompt: [planAtPrompt],
    edit: [guardEdit],
    edited: [afterEdit],
    ran: [afterCommand],
    asked: [planAsked],
    other: [beforeQuestion],
};
