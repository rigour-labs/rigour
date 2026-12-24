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
    const run = spawnSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', timeout: 20_000, maxBuffer: 64 * 1024 * 1024 });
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
    const cut = [...Object.entries(removedByFile(diff)).map(([file, blocks]) => [file, blocks.flatMap(b => b.text)] as const), ...deletedFiles(diff)];
    const removed = Object.fromEntries(cut.filter(([file]) => mine(file)));
    return {
        base: upstream ?? base, removed, files: changedFiles(diff).filter(mine),
        added: addedLines(diff).filter(at => mine(at.file) && (!ownLines || ownLines.has(`${at.file}\u0000${at.line}`))),
    };
}

/** The contents of the files a diff deletes: code that went from one file to another went from somewhere. */
function deletedFiles(diff: string): Array<readonly [string, string[]]> {
    return diff.split(/^(?=diff --git )/m).filter(part => /^\+\+\+ \/dev\/null$/m.test(part)).map(part => {
        const file = /^--- a\/(.+)$/m.exec(part)?.[1] ?? '';
        return [file, part.slice(part.indexOf('\n@@')).split('\n').filter(line => line.startsWith('-')).map(line => line.slice(1))] as const;
    });
}

/** Every file a diff changes, adds, removes or renames, a renamed one by both names. */
function changedFiles(diff: string): string[] {
    return [...new Set([...diff.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)].flatMap(m => [m[2], m[1]]))];
}

export interface RoundSize { from: string; lines: number; files: number }

/** Where the round starts: the last push, when that came after the plan was approved; else the approval. */
function roundStart(here: PlanHere): string | undefined {
    const { head } = here.plan;
    const pushed = git(here.top, ['merge-base', 'HEAD', `refs/remotes/origin/${here.branch}`]);
    const later = pushed && head && pushed !== head && git(here.top, ['merge-base', '--is-ancestor', head, pushed]) !== undefined;
    return later ? pushed : planBase(here);
}

/** How big the round is: changed lines and files since it started, tests and generated files not counted. */
export function roundSize(here: PlanHere): RoundSize | undefined {
    const from = roundStart(here);
    if (!from) return undefined;
    const upstream = upstreamSince(here);
    const own = upstream ? new Set((git(here.top, ['diff', '--name-only', upstream]) ?? '').split('\n')) : undefined;
    const tracked = (git(here.top, ['diff', '--numstat', '--no-renames', from]) ?? '').split('\n').filter(Boolean).map(row => row.split('\t'))
        .filter(([, , file]) => !own || own.has(file)).map(([added, removed, file]) => ({ file, lines: (Number(added) || 0) + (Number(removed) || 0) }));
    const fresh = untrackedFiles(here.top).filter(file => !isLocalStateFile(file) && !wasThere(here, file)).map(file => ({ file, lines: linesIn(path.join(here.top, file)) }));
    const counted = [...tracked, ...fresh].filter(({ file }) => !followsCode(here.top, file));
    return { from, files: counted.length, lines: counted.reduce((sum, { lines }) => sum + lines, 0) };
}

function linesIn(file: string): number {
    try {
        return fs.readFileSync(file, 'utf8').split('\n').length - 1;
    } catch {
        return 0;
    }
}

/** Whether a round of about this size could have passed the next mark: the marks are the settings, then each doubling. */
export function nearsMark(plan: ApprovedPlan, about: { lines: number; files: number }): boolean {
    const level = plan.sizeSaid ? plan.sizeSaid.level * 2 : 1;
    return about.lines > plan.settings.lines * level || about.files > plan.settings.files * level;
}

/** What to say about a round that has passed the size a person can review well; undefined when that was said already. */
export function sizeNotice(plan: ApprovedPlan, size: RoundSize): { text: string; level: number } | undefined {
    const over = Math.max(size.lines / plan.settings.lines, size.files / plan.settings.files);
    if (over <= 1) return undefined;
    const level = 2 ** Math.floor(Math.log2(over));
    if (plan.sizeSaid?.from === size.from && plan.sizeSaid.level >= level) return undefined;
    return { level, text: `This round is ${size.lines} changed lines in ${size.files} files (tests and generated files not counted), big for one review. A good place to stop is after the step in hand: hand over what is done, then go on with the rest.` };
}
