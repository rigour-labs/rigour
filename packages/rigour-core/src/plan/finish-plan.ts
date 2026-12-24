/**
 * The end of a round of work under an approved plan: what the agent still has to settle, what waits for the person,
 * and what a person should read. Only what the agent can do itself holds it: undo or ask about a file it wrote outside
 * the plan, list a behaviour, give it a test. What could not be checked is said to the person and holds nobody, and so
 * is a change no agent was seen to make: a person's own, or a colleague's that a pull brought.
 */
import { spawnSync } from 'child_process';
import { openQuestions, type Question } from '../person/questions.js';
import { covers } from '../goal/goal.js';
import { askForBehaviour, someOf } from './approve-plan.js';
import { signalPlace } from './new-behaviour.js';
import { account } from './plan-behaviours.js';
import { planDiff, roundSize, sizeNotice, type PlanDiff } from './plan-diff.js';
import { isAnyTest, outsidePlan } from './plan-guard.js';
import { prove } from './plan-proof.js';
import { newSentences } from './new-sentences.js';
import { changePlan, planInForce, type Behaviour, type Finish, type PlanHere } from './plan-store.js';

/** More than this in one message is a wall nobody works through with care. */
const MAX_NAMED = 8;

export interface PlanFinish {
    here: PlanHere;
    /** What the agent has to do first, a line each; empty when it may finish. */
    hold: string[];
    /** Questions only the person can answer. */
    waiting: Question[];
    finish: Finish;
    /** Said once: the round has passed the size a person reviews well. */
    size?: string;
}

/** The person's open questions about this plan. */
export const planQuestions = (here: PlanHere): Question[] => openQuestions(here.top).filter(q => q.kind === 'plan-extra' && q.data?.plan === here.plan.id);

interface OutsideWork { hold: string[]; others: string[] }

function outsideWork(here: PlanHere, diff: PlanDiff, waiting: Question[]): OutsideWork {
    const added = Map.groupBy(diff.added, at => at.file);
    const asked = new Set(waiting.flatMap(q => (Array.isArray(q.data?.files) ? q.data.files as string[] : [])));
    const out = outsidePlan(here, diff.files, file => ({ added: added.get(file)?.map(at => at.text).join('\n'), removed: diff.removed[file]?.join('\n') })).filter(o => !asked.has(o.file));
    const [agents, others] = [out.filter(o => here.plan.wrote?.includes(o.file)), out.filter(o => !here.plan.wrote?.includes(o.file))];
    return {
        hold: agents.map(o => (o.refused
            ? `${o.file}: the person said no to changing it. Undo your change to it.`
            : `${o.file} is ${o.excluded ? `what the plan leaves out ("${o.excluded}")` : 'not in the plan'}. Undo your change to it, or ask: rigour plan add ${o.file} --why "<reason>"`)),
        others: others.length ? [`also changed outside the plan, by no agent Rigour saw: ${someOf(others.map(o => o.file))}`] : [],
    };
}

function missingLines(missing: ReturnType<typeof account>['missing']): string[] {
    const lines = missing.slice(0, MAX_NAMED).map(s => `${signalPlace(s)}: ${s.code.slice(0, 120)}. Not on your list: list it, or take it out.`);
    return missing.length > MAX_NAMED ? [...lines, `${missing.length - MAX_NAMED} more: rigour plan behaviours names them all.`] : lines;
}

const hasTests = (top: string): boolean => (spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: top, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout ?? '').split('\n').some(isAnyTest);

/** What a behaviour still needs from the agent; undefined when nothing. */
function needs(b: Behaviour, tested: boolean): string | undefined {
    const named = `"${b.behaviour}"`;
    if (b.no) return `${named}: the person said no to it. Take it out.`;
    if (!tested) return undefined;
    if (!b.test) return `${named} has no test. Add one that fails without it, and name it with "test".`;
    if (b.proof?.state === 'fails' || b.proof?.state === 'no-difference') return `${named} is not proven: ${b.proof.note}.`;
    return b.rule && !b.unchanged ? `${named} makes something that worked before act differently. Name a test of ordinary work it must not change, with "unchanged": it has to pass with and without the change.` : undefined;
}

/** What a person should know about a behaviour the runs could not settle. */
function unsettled(b: Behaviour, tested: boolean): string | undefined {
    if (b.no) return undefined;
    if (!tested) return `"${b.behaviour}": not proven, this repository has no tests`;
    if (b.proof?.state === 'not-run') return `"${b.behaviour}": not proven, ${b.proof.note}`;
    return b.proof?.state === 'weak' ? `"${b.behaviour}": weak proof, ${b.proof.note}` : undefined;
}

/** Steps whose files the round never touched and no listed behaviour is for. A step that names no file cannot be told. */
export function stepsNotDone(here: PlanHere, files: string[]): string[] {
    return here.plan.content.steps.filter(step => step.files.length > 0 && !here.plan.behaviours.some(b => b.step === step.id) && !step.files.some(p => files.some(file => covers(p, file))))
        .map(step => `${step.id}. ${step.text}`);
}

/** The kept list with this finish's proofs. What came in while the tests ran stays: a new entry, a person's answer. An entry whose lines are gone goes. */
function merged(stored: Behaviour[], judged: Behaviour[], known: Set<string>): Behaviour[] {
    return stored.flatMap(b => {
        const done = judged.find(d => d.behaviour === b.behaviour);
        if (!done) return known.has(b.behaviour) ? [] : [b];
        return [{ ...done, ...(b.yes ? { yes: b.yes } : {}), ...(b.no ? { no: b.no } : {}) }];
    });
}

/** Judges the round and keeps the result with the plan. Undefined when the plan's work changed nothing yet. */
export async function finishPlan(at: string, options: { session?: string; proofMs: number; again?: boolean; byPerson?: boolean }): Promise<PlanFinish | undefined> {
    let here = planInForce(at, options.session);
    const diff = here && planDiff(here);
    if (!here || !diff || diff.files.length === 0) return undefined;
    const known = new Set(here.plan.behaviours.map(b => b.behaviour));
    const { behaviours, missing } = account(here, diff);
    here = { ...here, plan: { ...here.plan, behaviours } };
    const proofs = await prove(here, diff, { timeoutMs: options.proofMs, again: options.again, byPerson: options.byPerson });
    for (const b of behaviours) b.proof = proofs.get(b.behaviour) ?? b.proof;
    for (const b of behaviours) if (b.step === 'extra' && !b.yes && !b.no) askForBehaviour(here, b);
    const waiting = planQuestions(here);
    const tested = hasTests(here.top);
    const outside = outsideWork(here, diff, waiting);
    const hold = [...outside.hold, ...missingLines(missing.filter(s => here.plan.wrote?.includes(s.file))), ...behaviours.map(b => needs(b, tested)).filter((line): line is string => !!line)];
    const size = roundSize(here);
    const big = size && sizeNotice(here.plan, size);
    const finish: Finish = {
        at: new Date().toISOString(), open: [...hold, ...outside.others, ...behaviours.map(b => unsettled(b, tested)).filter((line): line is string => !!line)],
        waiting: waiting.map(q => q.ask), notDone: stepsNotDone(here, diff.files), sentences: newSentences(here.top, diff), lines: size?.lines ?? 0, files: size?.files ?? 0,
    };
    const plan = changePlan(here.top, here.branch, stored => {
        stored.finish = finish;
        if (size && big) stored.sizeSaid = { from: size.from, level: big.level };
        stored.behaviours = merged(stored.behaviours, behaviours, known);
    });
    return { here: { ...here, plan: plan ?? here.plan }, hold: here.plan.settings.guard === 'warn' ? [] : hold, waiting, finish, ...(big ? { size: big.text } : {}) };
}
