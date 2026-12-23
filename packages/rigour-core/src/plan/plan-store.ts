/**
 * The plans a person approved, one file per branch, kept outside the repository with their other decisions
 * (person/person-dir.ts): an agent cannot change what it is held to by editing a file it can see. The last plan of a
 * branch is the one in force, until a person ends it, approves another, or the branch is merged. Finding it costs two
 * small file reads and no git process: the edit hook asks on every edit.
 */
import fs from 'fs';
import path from 'path';
import type { Decision } from '../person/decisions.js';
import { changePersonFile, personDir, readPersonFile } from '../person/person-dir.js';
import { branchFile } from '../task/thread.js';
import { checkoutOf, commonGitDir } from '../utils/local-state.js';
import type { PlanContent } from './parse-plan.js';
import type { PlanSettings } from './plan-settings.js';

/** Who said yes, where and when. */
export type Approval = Pick<Decision, 'by' | 'via' | 'at'>;

/** A file, folder or glob a person let in after the plan was approved. */
export interface Extra extends Approval { file: string; why?: string }

export interface TestRef { file: string; name: string }

/** What the test runs showed for a behaviour (plan-proof.ts). */
export interface Proof {
    state: 'proven' | 'weak' | 'fails' | 'no-difference' | 'not-run';
    note: string;
    /** What it was run on: the same behaviour on the same code is not run twice. */
    of: string;
}

/** Something the work does now that it did not do before, as the agent listed it. */
export interface Behaviour {
    behaviour: string;
    /** The step it belongs to; `extra` when it is in none, which needs a person's yes. */
    step: number | 'extra';
    /** The lines that do it: the file, and the text of the line. */
    where: Array<{ file: string; code: string }>;
    test?: TestRef;
    /** It makes something that exists act differently, so ordinary work needs a test too. */
    rule: boolean;
    unchanged?: TestRef;
    yes?: Approval;
    no?: Approval;
    proof?: Proof;
}

/** A plan's last finish: what stayed open, and what a person should read. */
export interface Finish { at: string; open: string[]; waiting: string[]; notDone: string[]; sentences: Array<{ file: string; line: number; text: string }>; lines: number; files: number }

export interface ApprovedPlan extends Approval {
    id: string;
    content: PlanContent;
    settings: PlanSettings;
    /** The agent session it was approved in. */
    session?: string;
    /** On the main branch, which is never merged, a plan holds only the session it was approved in. */
    onMain: boolean;
    /** The work went on in a branch made from here, which has its own copy. */
    movedTo?: string;
    head?: string;
    /** The work as it was when the plan was approved: a commit of the tracked files, or `head`. */
    base?: string;
    /** Untracked files that were there already: size and time, so an untouched one is never the plan's work. */
    before: Record<string, string>;
    extras: Extra[];
    refused: string[];
    behaviours: Behaviour[];
    /** The round's size last said, and the commit the round was counted from. */
    sizeSaid?: { from: string; level: number };
    /** What a person decided that the agent has not been told. */
    news: string[];
    finish?: Finish;
    /** The last thing the person was told at a finish, so it is said once. */
    finishSaid?: string;
    ended?: { at: string; why: string };
}

interface BranchPlans { branch: string; plans: ApprovedPlan[] }

/** Enough history for a long branch's rounds. */
const PLANS_KEPT = 20;
/** A branch made this long after a plan was approved is other work; so is a second one, made after the first took the plan. */
const CARRY_WITHIN_MS = 12 * 60 * 60_000;
const SECOND_WITHIN_MS = 30 * 60_000;

const FOLDER = 'plans';
const fileOf = (branch: string): string => path.join(FOLDER, `${path.basename(branchFile(branch), '.jsonl')}.json`);

function read(cwd: string, name: string): BranchPlans | undefined {
    return readPersonFile<BranchPlans | undefined>(cwd, name, found => {
        const store = found as Partial<BranchPlans> | null;
        return typeof store?.branch === 'string' && Array.isArray(store.plans) ? store as BranchPlans : undefined;
    }, undefined);
}

export interface PlanHere { top: string; branch: string; plan: ApprovedPlan }

/** Where a file or folder is worked on: its checkout's top and branch; undefined outside a repository or on no branch. */
export function planPlace(at: string): { top: string; branch: string } | undefined {
    const checkout = checkoutOf(at);
    return checkout?.branch ? { top: checkout.top, branch: checkout.branch } : undefined;
}

/** Every plan approved on the branch, oldest first, ended ones too. */
export const plansOf = (top: string, branch: string): ApprovedPlan[] => read(top, fileOf(branch))?.plans ?? [];

/** The plan in force for the checkout holding `at`. `session`: whose work is asked about, where an agent says. */
export function planInForce(at: string, session?: string): PlanHere | undefined {
    const place = planPlace(at);
    if (!place) return undefined;
    if (!fs.existsSync(path.join(personDir(place.top), FOLDER))) return undefined;
    const plan = plansOf(place.top, place.branch).at(-1) ?? carried(place.top, place.branch);
    if (!plan || plan.ended || plan.movedTo) return undefined;
    if (plan.onMain && session && plan.session && plan.session !== session) return undefined;
    return { ...place, plan };
}

/** Changes the branch's plan in force and returns it; undefined when there is none any more. */
export function changePlan(top: string, branch: string, change: (plan: ApprovedPlan) => void): ApprovedPlan | undefined {
    return changePlans(top, branch, plans => {
        const plan = plans.at(-1);
        if (!plan || plan.ended) return undefined;
        change(plan);
        return plan;
    });
}

export function changePlans<R>(top: string, branch: string, change: (plans: ApprovedPlan[]) => R): R {
    const name = fileOf(branch);
    return changePersonFile(top, name, () => read(top, name) ?? { branch, plans: [] }, store => {
        const result = change(store.plans);
        store.plans = store.plans.slice(-PLANS_KEPT);
        return result;
    });
}

/** When the branch was made, and at which commit, by the first line of its own log; undefined when git keeps none. */
function madeAt(top: string, branch: string): { at: number; commit: string } | undefined {
    const common = commonGitDir(top);
    if (!common) return undefined;
    let fd: number | undefined;
    try {
        fd = fs.openSync(path.join(common, 'logs', 'refs', 'heads', ...branch.split('/')), 'r');
        const start = Buffer.alloc(1024);
        const line = start.subarray(0, fs.readSync(fd, start, 0, start.length, 0)).toString('utf8').split('\n')[0];
        const made = /^0+ ([0-9a-f]{40,64}) .*?> (\d+) /.exec(line);
        return made ? { commit: made[1], at: Number(made[2]) * 1000 } : undefined;
    } catch {
        return undefined;
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
    }
}

/**
 * A plan approved before its branch was made ("yes", then `git switch -c`): the new branch started at the commit the
 * plan was approved on, just after. The branch gets its own copy, so several worktrees made for one plan are each held
 * to it; the main branch's own is then done.
 */
function carried(top: string, branch: string): ApprovedPlan | undefined {
    const made = madeAt(top, branch);
    if (!made || Date.now() - made.at > CARRY_WITHIN_MS) return undefined;
    // The branch's log counts whole seconds, so a branch made in the plan's own second is after it.
    const fits = (plan: ApprovedPlan) => {
        const after = made.at - Date.parse(plan.at);
        return !plan.ended && plan.head === made.commit && after > -1000 && after < (plan.onMain && !plan.movedTo ? CARRY_WITHIN_MS : SECOND_WITHIN_MS);
    };
    const dir = path.join(personDir(top), FOLDER);
    const from = fs.readdirSync(dir).filter(name => name.endsWith('.json')).map(name => read(top, path.join(FOLDER, name)))
        .map(store => ({ branch: store?.branch ?? '', plan: store?.plans.at(-1) }))
        .filter((found): found is { branch: string; plan: ApprovedPlan } => !!found.plan && fits(found.plan))
        .sort((a, b) => b.plan.at.localeCompare(a.plan.at))[0];
    if (!from) return undefined;
    const copy = { ...structuredClone(from.plan), onMain: false };
    delete copy.movedTo;
    if (from.plan.onMain) changePlan(top, from.branch, plan => { plan.movedTo = branch; });
    return changePlans(top, branch, plans => {
        if (!plans.length) plans.push(copy); // another process carried it first
        return plans.at(-1);
    });
}
