/**
 * What the work changed since the plan was approved, committed or not, new files too. What came from elsewhere is not
 * the plan's: files that were there untracked before, and lines a merge or a rebase brought in from the main branch.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { branchBase, untrackedFiles } from '../gates/logic-drift-git-base.js';
import { diffFromGit } from '../review/git-diff.js';
import { addedLines, removedByFile, type AddedLine } from '../utils/diff.js';
import { isLocalStateFile } from '../utils/local-state.js';
import { stampOf } from './approve-plan.js';
import { followsCode } from './plan-guard.js';
import type { ApprovedPlan, PlanHere } from './plan-store.js';

function git(cwd: string, args: string[]): string | undefined {
    const run = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 20_000, maxBuffer: 64 * 1024 * 1024 });
    return run.status === 0 ? run.stdout.trim() : undefined;
}

/** The commit the plan's work is measured from; its snapshot can be gone after weeks, then the commit it was made on. */
function planBase(here: PlanHere): string | undefined {
    const { base, head } = here.plan;
    return [base, head].find(commit => commit && git(here.top, ['cat-file', '-e', `${commit}^{commit}`]) !== undefined);
}

/** Where the main branch's own work ends, when some of it came in after the plan was approved. */
function upstreamSince(here: PlanHere): string | undefined {
    const branch = branchBase(here.top);
    const point = branch?.onMain ? git(here.top, ['merge-base', 'HEAD', '@{upstream}']) : branch?.base;
    if (!point || !here.plan.head) return undefined;
    return git(here.top, ['merge-base', '--is-ancestor', point, here.plan.head]) === undefined ? point : undefined;
}

const wasThere = (here: PlanHere, file: string): boolean => {
    const before = here.plan.before[file];
    return before !== undefined && before === stampOf(path.join(here.top, file));
};

export interface PlanDiff {
    /** The commit to put the tests of a behaviour back on. */
    base: string;
    files: string[];
    added: AddedLine[];
    removed: Record<string, string[]>;
}

/** The plan's work; undefined when there is no commit left to measure it from. */
export function planDiff(here: PlanHere): PlanDiff | undefined {
    const base = planBase(here);
    if (!base) return undefined;
    const diff = diffFromGit(here.top, { mode: 'since', commit: base });
    const upstream = upstreamSince(here);
    const own = upstream ? diffFromGit(here.top, { mode: 'since', commit: upstream }) : undefined;
    const ownLines = own === undefined ? undefined : new Set(addedLines(own).map(at => `${at.file}\u0000${at.line}`));
    const ownFiles = own === undefined ? undefined : new Set(changedFiles(own));
    const mine = (file: string) => (!ownFiles || ownFiles.has(file)) && !wasThere(here, file);
    const removed = Object.fromEntries(Object.entries(removedByFile(diff)).filter(([file]) => mine(file)).map(([file, blocks]) => [file, blocks.flatMap(b => b.text)]));
    return {
        base: upstream ?? base, removed, files: changedFiles(diff).filter(mine),
        added: addedLines(diff).filter(at => mine(at.file) && (!ownLines || ownLines.has(`${at.file}\u0000${at.line}`))),
    };
}

/** Every file a diff changes, adds, removes or renames, a renamed one by both names. */
function changedFiles(diff: string): string[] {
    return [...new Set([...diff.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)].flatMap(m => [m[2], m[1]]))];
}

export interface RoundSize { from: string; lines: number; files: number }

/** How big the round is: changed lines and files since the plan was approved or the last push, whichever is later. */
export function roundSize(here: PlanHere): RoundSize | undefined {
    const base = planBase(here);
    if (!base) return undefined;
    const pushed = git(here.top, ['merge-base', 'HEAD', `refs/remotes/origin/${here.branch}`]);
    const later = pushed && pushed !== here.plan.head && here.plan.head && git(here.top, ['merge-base', '--is-ancestor', here.plan.head, pushed]) !== undefined;
    const from = later ? pushed : base;
    const upstream = upstreamSince(here);
    const own = upstream ? new Set((git(here.top, ['diff', '--name-only', upstream]) ?? '').split('\n')) : undefined;
    const counted = (file: string) => !followsCode(here.top, file) && (!own || own.has(file));
    let lines = 0;
    let files = 0;
    for (const row of (git(here.top, ['diff', '--numstat', '--no-renames', from]) ?? '').split('\n')) {
        const [added, removed, file] = row.split('\t');
        if (!file || !counted(file)) continue;
        files++;
        lines += (Number(added) || 0) + (Number(removed) || 0);
    }
    for (const file of untrackedFiles(here.top)) {
        if (isLocalStateFile(file) || wasThere(here, file) || followsCode(here.top, file)) continue;
        files++;
        lines += linesIn(path.join(here.top, file));
    }
    return { from, lines, files };
}

function linesIn(file: string): number {
    try {
        return fs.readFileSync(file, 'utf8').split('\n').length - 1;
    } catch {
        return 0;
    }
}

/** What to say about a round that has passed the size a person can review well; undefined when that was said already. */
export function sizeNotice(plan: ApprovedPlan, size: RoundSize): { text: string; level: number } | undefined {
    const over = Math.max(size.lines / plan.settings.lines, size.files / plan.settings.files);
    if (over <= 1) return undefined;
    const level = 2 ** Math.floor(Math.log2(over));
    if (plan.sizeSaid?.from === size.from && plan.sizeSaid.level >= level) return undefined;
    return { level, text: `This round is ${size.lines} changed lines in ${size.files} files (tests and generated files not counted), big for one review. A good place to stop is after the step in hand: hand over what is done, then go on with the rest.` };
}
