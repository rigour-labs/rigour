/**
 * How a plan comes into force and changes: proposed (a question to the person), approved, added to, ended. Only a
 * person's yes puts anything in force; what each function records says who, where and when.
 *
 * A new plan replaces the one in force: a small plan approved for a round of fixes holds that round to the small plan,
 * not to everything the branch was ever allowed. It keeps the earlier one's files only when it says it adds to it, or
 * when it names no file itself.
 */
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { branchBase, untrackedFiles } from '../gates/logic-drift-git-base.js';
import { recordDecision, type Decision, type DecisionKind } from '../person/decisions.js';
import { askPerson, openQuestions, withdrawQuestion, type Question } from '../person/questions.js';
import { covers } from '../goal/goal.js';
import { commitsMade } from './branch-past.js';
import { parsePlan, type PlanContent } from './parse-plan.js';
import { repoFiles } from './plan-paths.js';
import { planSettings } from './plan-settings.js';
import { changePlan, changePlans, planPlace, plansOf, type ApprovedPlan, type Behaviour, type PlanHere } from './plan-store.js';

/** Past this a plan is likely too much for one review. */
const BIG_STEPS = 4;
const BIG_FILES = 15;
const FILES_NAMED = 8;
/** Untracked files remembered as there before the plan. */
const BEFORE_KEPT = 500;

export type PersonSaid = Pick<Decision, 'by' | 'via'> & { session?: string; /** Report-only: said, never stopped. */ soft?: boolean; /** The answer to a question, which records it. */ answered?: boolean };

const sha = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 10);

function git(cwd: string, args: string[]): string | undefined {
    const run = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 20_000 });
    return run.status === 0 ? run.stdout.trim() : undefined;
}

/** A few names, then how many more. */
export const someOf = (names: string[], max = FILES_NAMED): string => names.slice(0, max).join(', ') + (names.length > max ? ` and ${names.length - max} more` : '');

/** The work as it is now: a commit of the tracked files that no branch names, so nothing in the checkout moves. */
function snapshot(top: string): Pick<ApprovedPlan, 'head' | 'base' | 'before' | 'onMain'> {
    const head = git(top, ['rev-parse', '--verify', '-q', 'HEAD']);
    const dirty = head ? git(top, ['-c', 'user.name=rigour', '-c', 'user.email=rigour@localhost', 'stash', 'create']) : undefined;
    const before: Record<string, string> = {};
    for (const file of untrackedFiles(top).slice(0, BEFORE_KEPT)) before[file] = stampOf(path.join(top, file));
    return { before, onMain: !!branchBase(top)?.onMain, ...(head ? { head, base: dirty || head } : {}) };
}

/** A file's size and time, enough to tell whether it was written since. */
export function stampOf(file: string): string {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    return stat ? `${stat.size}:${Math.round(stat.mtimeMs)}` : '';
}

/** What a plan in force keeps when another is approved over it. */
function over(earlier: ApprovedPlan | undefined, next: PlanContent): { content: PlanContent; kept: 'all' | 'files' | undefined } {
    if (!earlier) return { content: next, kept: undefined };
    const had = earlier.content;
    const extras = earlier.extras.map(e => e.file);
    if (next.adds) {
        const steps = [...had.steps, ...next.steps.map(step => ({ ...step, id: step.id + had.steps.length }))];
        return { kept: 'all', content: { ...next, steps, files: [...new Set([...had.files, ...next.files])], notIncluded: [...had.notIncluded, ...next.notIncluded], text: `${had.text}\n\n---\n\n${next.text}` } };
    }
    if (next.files.length || !(had.files.length + extras.length)) return { content: next, kept: undefined };
    return { kept: 'files', content: { ...next, files: [...new Set([...had.files, ...extras])], notIncluded: [...next.notIncluded, ...had.notIncluded] } };
}

/** Puts a plan a person said yes to in force on the checkout's branch. Undefined where plans are off, or on no branch. */
export function approvePlan(cwd: string, text: string, said: PersonSaid): { here: PlanHere; tell: string[] } | undefined {
    const place = planPlace(cwd);
    if (!place || place.detached || !text.trim()) return undefined;
    const settings = planSettings(place.top);
    if (settings.guard === 'off') return undefined;
    if (said.soft) settings.guard = 'warn';
    const at = new Date().toISOString();
    const earlier = plansOf(place.top, place.branch).filter(plan => !plan.ended && !plan.movedTo).at(-1);
    const { content, kept } = over(earlier, parsePlan(text, repoFiles(place.top)));
    const plan: ApprovedPlan = {
        id: sha(`${text}\u0000${at}`), at, by: said.by, via: said.via, content, settings, ...(said.session ? { session: said.session } : {}),
        ...snapshot(place.top), extras: [], refused: [], behaviours: [], news: [],
        ...(kept === 'all' && earlier ? { base: earlier.base, before: earlier.before, extras: earlier.extras, behaviours: earlier.behaviours, wrote: earlier.wrote } : {}),
    };
    changePlans(place.top, place.branch, plans => {
        const last = plans.at(-1);
        if (last && !last.ended) last.ended = { at, why: kept ? 'taken into a new plan' : 'replaced by a new plan' };
        plans.push(plan);
    });
    withdrawFor(place.top, place.branch, 'plan', 'plan-extra');
    if (!said.answered) recordDecision(place.top, { kind: 'plan', key: `${place.branch}:${plan.id}`, answer: 'yes', by: said.by, via: said.via });
    return { here: { ...place, plan }, tell: approvedLines(place.branch, plan, earlier, kept) };
}

/** What the person reads once a plan is in force: what it holds, what it does not, and whether it is too much for one review. */
function approvedLines(branch: string, plan: ApprovedPlan, earlier: ApprovedPlan | undefined, kept: 'all' | 'files' | undefined): string[] {
    const { files, steps } = plan.content;
    const holds = plan.settings.guard === 'warn' ? 'Rigour says when an edit is outside it, and does not stop it' : 'An edit anywhere else waits for your yes';
    const lines = [files.length
        ? `Rigour keeps the work on ${branch} to the plan you approved: ${steps.length} step(s), ${someOf(files)}. ${holds}. To end it: rigour plan end.`
        : `Rigour keeps the plan you approved for ${branch} in front of the AI. It names no file Rigour can find, so no edit is stopped; new behaviour is still checked at the finish.`];
    if (kept === 'files') lines.push('It names no files of its own, so the earlier plan\'s files still hold.');
    if (kept === 'all') lines.push('It adds to the earlier plan, which still holds.');
    if (earlier && !kept) lines.push('It replaces the earlier plan: a file only that one named is asked about again. A plan that says "adds to the earlier plan" keeps both.');
    const split = splitAdvice(plan.content);
    return split ? [...lines, split] : lines;
}

/** Where to cut a plan that is likely too much for one review; undefined when it is not. */
function splitAdvice(content: PlanContent): string | undefined {
    if (content.steps.length <= BIG_STEPS && content.files.length <= BIG_FILES) return undefined;
    const rounds: number[][] = [];
    let files = new Set<string>();
    for (const step of content.steps) {
        const round = rounds.at(-1);
        const both = new Set([...files, ...step.files]);
        if (!round || round.length >= BIG_STEPS || both.size > BIG_FILES) { rounds.push([step.id]); files = new Set(step.files); }
        else { round.push(step.id); files = both; }
    }
    const named = rounds.map(ids => (ids.length > 1 ? `steps ${ids[0]}-${ids.at(-1)}` : `step ${ids[0]}`));
    const where = named.length > 1 ? ` It could go in ${named.length} rounds: ${named.join(', then ')}.` : '';
    return `This plan is likely too big for one review (${content.steps.length} steps, ${content.files.length} files).${where}`;
}

/** What Rigour reads in a plan before anyone approves it, or why it could not be approved here. */
export function previewPlan(cwd: string, text: string): { top: string; branch: string; content: PlanContent } | { refused: string } {
    const place = planPlace(cwd);
    if (!place || place.detached) return { refused: 'A plan is kept per branch, and this is not a branch of a git repository.' };
    if (planSettings(place.top).guard === 'off') return { refused: 'Plans are off here (plan.guard: off in rigour.yml, or RIGOUR_PLAN=off).' };
    if (!text.trim()) return { refused: 'The plan is empty.' };
    return { ...place, content: parsePlan(text, repoFiles(place.top)) };
}

/** Asks the person to approve a plan; the question, or why there is none. */
export function proposePlan(cwd: string, text: string, soft = false): { question: Question; content: PlanContent } | { refused: string } {
    const place = previewPlan(cwd, text);
    if ('refused' in place) return place;
    const { content } = place;
    const plans = plansOf(place.top, place.branch).length;
    withdrawFor(place.top, place.branch, 'plan'); // a plan written again takes the place of the one still asked about
    const question = askPerson(place.top, {
        kind: 'plan', key: `${place.branch}:${plans}:${sha(text)}`,
        ask: `Keep the work on ${place.branch} to this plan: ${content.goal || 'as written'}?`,
        evidence: planLines(content), proposal: text, data: { top: place.top, branch: place.branch, soft },
    });
    return question ? { question, content } : { refused: 'A person has already said no to this plan. Change it, or ask them what they want instead.' };
}

/** A plan in a few lines: its steps, its files and what is left out. */
export function planLines(content: PlanContent): string[] {
    return [
        ...content.steps.map(step => `${step.id}. ${step.text}`),
        content.files.length ? `Files: ${someOf(content.files, 15)}` : 'Files: none named, so no edit would be stopped',
        ...(content.notIncluded.length ? [`Not included: ${content.notIncluded.map(e => e.text).join('; ')}`] : []),
    ];
}

/** The checkout a question was asked in, while it is still on that branch; else the one the answer came from. */
function askedIn(cwd: string, data: Record<string, unknown>): string {
    const top = String(data.top ?? '');
    return top && planPlace(top)?.branch === data.branch && !planPlace(top)?.detached ? top : cwd;
}

type Effect = (cwd: string, question: Question, given: Pick<Decision, 'answer' | 'by' | 'via'>) => string | undefined;

/** A person's answer to a proposed plan (person/answer.ts). */
export const planAnswered: Effect = (cwd, question, given) => {
    if (given.answer === 'no') return 'The plan is not in force.';
    const data = question.data ?? {};
    const at = askedIn(cwd, data);
    if (planPlace(at)?.branch !== data.branch) throw new Error(`${String(data.branch)} is not checked out here: switch to it, then answer.`);
    const approved = approvePlan(at, question.proposal ?? '', { by: given.by, via: given.via, answered: true, soft: data.soft === true });
    if (!approved) throw new Error('Plans are off here, so nothing would hold the work to it.');
    if (given.via !== 'chat') tellAgent(approved.here, 'The person approved the plan you proposed. It is in force now.');
    return approved.tell.join(' ');
};

/** Lets files into the plan, as a person decided; also the record that they did. */
export function allowFiles(here: PlanHere, files: string[], said: PersonSaid, why?: string): void {
    const at = new Date().toISOString();
    recordDecision(here.top, { kind: 'plan-extra', key: `${here.plan.id}:${files.join(',')}`, answer: 'yes', by: said.by, via: said.via, ...(why ? { note: why } : {}) });
    changePlan(here.top, here.branch, plan => addExtras(plan, files, { by: said.by, via: said.via, at }, why));
}

function addExtras(plan: ApprovedPlan, files: string[], yes: Pick<Decision, 'by' | 'via' | 'at'>, why?: string): void {
    plan.extras.push(...files.filter(file => !plan.extras.some(e => e.file === file)).map(file => ({ file, ...yes, ...(why ? { why } : {}) })));
    plan.refused = plan.refused.filter(file => !files.includes(file));
}

/** Whether an earlier plan of the branch, since replaced, had the file. */
export const inEarlierPlan = (here: PlanHere, file: string): boolean => plansOf(here.top, here.branch).some(plan => plan.id !== here.plan.id && plan.content.files.some(p => covers(p, file)));

/** Asks the person to let files into the plan, one question for all of them; undefined when they said no before. */
export function askForFiles(here: PlanHere, files: string[], why?: string): Question | undefined {
    const wanted = [...new Set(files)].sort();
    if (wanted.every(file => here.plan.refused.includes(file))) return undefined;
    // One question for files needed together takes the place of those asked one by one.
    for (const open of openQuestions(here.top)) {
        const asked = open.kind === 'plan-extra' && open.data?.plan === here.plan.id && Array.isArray(open.data.files) ? open.data.files as string[] : [];
        if (asked.length && asked.length < wanted.length && asked.every(file => wanted.includes(file))) withdrawQuestion(here.top, 'plan-extra', open.key);
    }
    const out = [
        ...wanted.flatMap(file => here.plan.content.notIncluded.filter(e => e.paths.some(p => covers(p, file))).map(e => `${file}: the plan leaves out "${e.text}"`)),
        ...wanted.filter(file => inEarlierPlan(here, file)).map(file => `${file}: an earlier plan of this branch had it`),
    ];
    return askPerson(here.top, {
        kind: 'plan-extra', key: `${here.plan.id}:${wanted.join(',')}`,
        ask: `Let the AI also change ${someOf(wanted)}, which the plan for ${here.branch} does not include?`,
        evidence: [`The plan: ${here.plan.content.goal}`, ...out, ...(why ? [`The AI says why: ${why}`] : [])],
        data: { top: here.top, branch: here.branch, plan: here.plan.id, files: wanted, ...(why ? { why } : {}) },
    });
}

/** Asks the person about a behaviour that belongs to no step of the plan. */
export function askForBehaviour(here: PlanHere, extra: Behaviour): Question | undefined {
    return askPerson(here.top, {
        kind: 'plan-extra', key: `${here.plan.id}:behaviour:${sha(extra.behaviour)}`,
        ask: `Keep this, which the plan for ${here.branch} does not ask for: ${extra.behaviour}?`,
        evidence: [`The plan: ${here.plan.content.goal}`, ...extra.where.map(at => `${at.file}: ${at.code}`)],
        data: { top: here.top, branch: here.branch, plan: here.plan.id, behaviour: extra.behaviour },
    });
}

/** A person's answer about something outside the plan (person/answer.ts). */
export const extraAnswered: Effect = (cwd, question, given) => {
    const data = question.data ?? {};
    const files = Array.isArray(data.files) ? data.files as string[] : [];
    const yes = given.answer === 'yes';
    const at = new Date().toISOString();
    const what = files.length ? someOf(files) : `"${String(data.behaviour)}"`;
    const done = changePlan(cwd, String(data.branch), plan => {
        if (plan.id !== data.plan) return;
        if (files.length && yes) addExtras(plan, files, { by: given.by, via: given.via, at }, typeof data.why === 'string' ? data.why : undefined);
        else if (files.length) plan.refused = [...new Set([...plan.refused, ...files])];
        for (const listed of plan.behaviours) if (listed.behaviour === data.behaviour) listed[yes ? 'yes' : 'no'] = { by: given.by, via: given.via, at };
        if (given.via !== 'chat') plan.news.push(yes ? `The person said yes: ${what} is part of the plan now.` : `The person said no to ${what}: do without it, and take out what you wrote for it.`);
    });
    if (done?.id !== data.plan) return 'That plan is no longer in force, so nothing changed.';
    return yes ? `${what} is part of the plan now.` : `${what} stays out of the plan.`;
};

function tellAgent(here: PlanHere, news: string): void {
    changePlan(here.top, here.branch, plan => { plan.news.push(news); });
}

/** Takes back the branch's open questions that no longer matter. */
function withdrawFor(top: string, branch: string, ...kinds: DecisionKind[]): void {
    for (const open of openQuestions(top)) if (kinds.includes(open.kind) && open.data?.branch === branch) withdrawQuestion(top, open.kind, open.key);
}

export function endPlan(here: PlanHere, why: string): void {
    changePlan(here.top, here.branch, plan => { plan.ended = { at: new Date().toISOString(), why }; });
    withdrawFor(here.top, here.branch, 'plan-extra');
}

/** The files changed by commits made on the branch since the plan; those an agent wrote where git keeps no log of the branch. */
function ownWork({ top, branch, plan }: PlanHere): string[] {
    const made = commitsMade(top, branch, plan.at);
    if (made && !made.length) return [];
    const changed = git(top, made ? ['log', '--no-walk', '--ignore-missing', '--format=', '--name-only', '-z', '--no-renames', ...made] : ['diff', '--name-only', '-z', plan.head!, 'HEAD']);
    const files = [...new Set((changed ?? '').split('\0').map(file => file.trim()).filter(Boolean))];
    return made ? files : files.filter(file => plan.wrote?.includes(file));
}

/**
 * Ends a plan whose branch is merged: planned work was committed on it, nothing is left uncommitted, and the main branch
 * has it (as commits, or as the same contents after a squash). What a merge or a pull brought in is no work of the
 * plan's. Asked when a session starts and at the finish, not on edits.
 */
export function endIfMerged(here: PlanHere): boolean {
    const { top, plan } = here;
    const main = plan.onMain || !plan.head ? undefined : branchBase(top)?.mainRef;
    if (!main) return false;
    const changed = ownWork(here);
    if (!changed.some(file => plan.content.files.length === 0 || plan.content.files.some(p => covers(p, file)))) return false;
    if (git(top, ['status', '--porcelain', '--untracked-files=no']) !== '') return false;
    const merged = git(top, ['merge-base', '--is-ancestor', 'HEAD', main]) !== undefined || git(top, ['diff', '--quiet', 'HEAD', main, '--', ...changed]) !== undefined;
    if (merged) endPlan(here, 'the branch is merged');
    return merged;
}

