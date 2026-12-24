/** The plan as it is kept, for Studio, a terminal and a pull request: what was approved, what was added, what is proven. */
import { someOf } from './approve-plan.js';
import { planQuestions, stepsNotDone } from './finish-plan.js';
import { planDiff } from './plan-diff.js';
import { planInForce, planPlace, plansOf, type ApprovedPlan, type Behaviour, type Finish } from './plan-store.js';

export interface PlanRecord extends Pick<ApprovedPlan, 'id' | 'by' | 'via' | 'at' | 'extras' | 'refused' | 'behaviours' | 'ended'> {
    branch: string;
    /** Whether it holds the work now; false for a branch's last plan once it ended. */
    inForce: boolean;
    guard: 'off' | 'warn' | 'on';
    goal: string;
    /** The plan as it was written. */
    text: string;
    steps: Array<ApprovedPlan['content']['steps'][number] & { done: boolean }>;
    files: string[];
    notIncluded: string[];
    /** What waits for the person's yes or no, by the question's id (person/questions.ts). */
    waiting: Array<{ id: string; ask: string }>;
    /** The last finish: what stayed open, the sentences people will read, the round's size. */
    finish?: Finish;
    earlier: Array<{ goal: string; at: string; by: string; ended: string }>;
}

/** The plan in force on the checkout's branch, or the last one there; undefined when none was ever approved. */
export function planRecord(cwd: string): PlanRecord | undefined {
    const inForce = planInForce(cwd);
    const place = inForce ?? planPlace(cwd);
    if (!place) return undefined;
    const plans = plansOf(place.top, place.branch);
    const plan = inForce?.plan ?? plans.at(-1);
    if (!plan) return undefined;
    const here = { top: place.top, branch: place.branch, plan };
    const { content, settings } = plan;
    const left = new Set(stepsNotDone(here, planDiff(here)?.files ?? []).map(step => Number.parseInt(step, 10)));
    return {
        id: plan.id, branch: place.branch, inForce: !!inForce, by: plan.by, via: plan.via, at: plan.at, guard: settings.guard, goal: content.goal, text: content.text,
        steps: content.steps.map(step => ({ ...step, done: !left.has(step.id) })), files: content.files, notIncluded: content.notIncluded.map(e => e.text),
        extras: plan.extras, refused: plan.refused, behaviours: plan.behaviours, waiting: planQuestions(here).map(q => ({ id: q.id, ask: q.ask })),
        ...(plan.finish ? { finish: plan.finish } : {}), ...(plan.ended ? { ended: plan.ended } : {}),
        earlier: plans.filter(p => p !== plan && p.id !== plan.id).map(p => ({ goal: p.content.goal, at: p.at, by: p.by, ended: p.ended?.why ?? '' })),
    };
}

const PROOF: Record<string, string> = { proven: 'proven', weak: 'weak proof', fails: 'not proven', 'no-difference': 'not proven', 'not-run': 'not proven' };

/** A behaviour and how far it is proven, in one line. */
export function behaviourLine(b: Behaviour): string {
    const from = b.step === 'extra' ? `not in the plan, ${b.yes ? `${b.yes.by} said yes` : b.no ? 'the person said no' : 'waiting for the person'}` : `step ${b.step}`;
    const proof = b.proof ? `${PROOF[b.proof.state]}: ${b.proof.note}` : b.test ? `test: ${b.test.name}, not run yet` : 'no test';
    return `${b.behaviour} (${from}; ${proof})`;
}

const section = (title: string, lines: string[]): string[] => (lines.length ? ['', title, ...lines.map(line => `- ${line}`)] : []);

function bodyLines(plan: PlanRecord, heading: (title: string) => string): string[] {
    const { finish } = plan;
    return [
        ...section(heading('Steps'), plan.steps.map(step => `${step.id}. ${step.text}${step.done ? '' : ' (nothing done yet)'}`)),
        ...section(heading('Not included'), plan.notIncluded),
        ...section(heading('Added with a person\'s yes'), plan.extras.map(e => `${e.file}, ${e.by}${e.why ? `: ${e.why}` : ''}`)),
        ...section(heading('What it does now'), plan.behaviours.map(behaviourLine)),
        ...section(heading('Waiting for the person'), plan.waiting.map(q => q.ask)),
        ...section(heading('Still open'), finish?.open ?? []),
        ...section(heading('New words people will read'), (finish?.sentences ?? []).map(s => `${s.file}:${s.line} "${s.text}"`)),
    ];
}

export function planText(plan: PlanRecord): string {
    const state = plan.inForce ? (plan.guard === 'warn' ? 'in force, only said' : 'in force') : `ended: ${plan.ended?.why ?? 'by a person'}`;
    const size = plan.finish ? [`Size: ${plan.finish.lines} changed lines in ${plan.finish.files} files (tests and generated files not counted)`] : [];
    return [`${plan.goal}`, `${plan.branch}, approved by ${plan.by} on ${plan.at.slice(0, 10)}, ${state}`, `Files: ${plan.files.length ? someOf(plan.files, 20) : 'none named'}`, ...size, ...bodyLines(plan, title => `${title}:`)].join('\n');
}

/** For a pull request's description. */
export function planMarkdown(plan: PlanRecord): string {
    return [`## Plan: ${plan.goal}`, '', `Approved by ${plan.by} on ${plan.at.slice(0, 10)}.`, ...bodyLines({ ...plan, waiting: plan.waiting }, title => `**${title}**`)].join('\n').replace(/^(\*\*.+\*\*)$/gm, '$1\n');
}
