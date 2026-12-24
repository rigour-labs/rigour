/** The plan as the AI is reminded of it: short enough to be read at every prompt, the step and its proof at each file. */
import { someOf } from './approve-plan.js';
import { stepOf } from './plan-guard.js';
import type { PlanHere } from './plan-store.js';

const MAX = 700;
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** The plan in a few lines: its goal, the step in hand, its files and what is not included. */
export function planReminder(here: PlanHere, inHand?: number): string {
    const { content, extras, settings } = here.plan;
    const steps = content.steps.map(step => `${step.id}. ${cut(step.text, 60)}`);
    const now = content.steps.find(step => step.id === inHand);
    const files = [...content.files, ...extras.map(e => e.file)];
    const rule = settings.guard === 'warn' ? 'Say so when you go outside it.' : 'Anything outside it needs the person\'s yes first: rigour plan add <files> --why "<reason>".';
    const head = [`The plan a person approved for ${here.branch}: ${cut(content.goal, 120)}`, ...(now ? [`Step in hand: ${now.id}. ${cut(now.text, 100)}`] : [])];
    const tail = [
        ...(files.length ? [`Files: ${cut(someOf(files, 6), 180)}`] : []),
        ...(content.notIncluded.length ? [`Not included: ${cut(content.notIncluded.map(e => e.text).join('; '), 120)}`] : []),
        rule,
    ];
    const room = MAX - [...head, ...tail].join('\n').length - 8;
    return [...head, ...(steps.length ? [cut(`Steps: ${steps.join(' ')}`, room)] : []), ...tail].join('\n');
}

/** A file's step and its proof, for the first edit of it in a session; empty when the plan has no step for it. */
export function fileReminder(here: PlanHere, file: string): string {
    const step = stepOf(here, file);
    if (!step) return '';
    return `${file} is step ${step.id} of the approved plan: ${cut(step.text, 160)}${step.proof ? `\nIts proof: ${cut(step.proof, 160)}` : ''}`;
}
