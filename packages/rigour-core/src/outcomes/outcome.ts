/**
 * What happened after a pull request merged: the CI result on its merge commit, the later commits on main that touched
 * its files within the window, and whether it was reverted. One record per merge commit, computed from git and one
 * GitHub read, and kept in `.rigour/outcomes.json`. Once the window has closed and CI has an answer, the record is
 * settled: it never changes and is never read from GitHub again.
 *
 * Follow-ups are read on main's first-parent history, by file, so a merge commit and a squash merge are read the same
 * way. Nothing here changes a lesson: lessons read these records as evidence (review-learning).
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { FIX, revertsPr } from '../review-learning/outcomes.js';
import { GH_TIMEOUT_MS, type Exec } from '../review/reviewer/exec.js';
import { appendBranchEvent } from '../task/thread.js';
import { writeJsonAtomic } from '../utils/file-lock.js';
import { sharedFile, sharedFileToWrite } from '../utils/shared-files.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** An unsettled record read this recently is kept as it is: its window is open, and reading it again every run starves the older ones. */
const RECHECK_MS = 12 * 60 * 60 * 1000;
const OUTCOMES_FILE = path.join('.rigour', 'outcomes.json');

/**
 * failure: a check that passed on the commit before the merge failed on the merge commit (the merge broke it; a check
 * already failing on main says nothing about this pull request); success: none did; pending while one runs; none when
 * there are no runs; unavailable when GitHub could not say.
 */
export type CiResult = 'success' | 'failure' | 'pending' | 'none' | 'unavailable';

export interface FollowUp {
    sha: string;
    at: string;
    subject: string;
    /** The pull request's files this commit touched. */
    files: string[];
    /** Its subject says it fixed something (the same words review-learning reads). */
    fix: boolean;
}

export interface PrOutcome {
    pr: number;
    mergeSha: string;
    mergedAt: string;
    branch: string;
    /** Who wrote the pull request: independence between pull requests is judged by it. */
    author: string;
    /** What the merge changed on main: its first-parent diff. */
    files: string[];
    ci: CiResult;
    followUps: FollowUp[];
    /** The commit that reverted it, when one did. */
    reverted?: { sha: string; subject: string };
    /** The end of the window: later commits count up to here. */
    windowEnd: string;
    /** The window has closed and CI has an answer: the record never changes again. */
    settled: boolean;
    checkedAt: string;
}

export interface OutcomeOptions {
    mainRef: string;
    windowDays: number;
    /** Only history before this time (a backtest); now when unset. */
    until?: string;
    /** The CI result for the merge commit against the commit before it on main (gh); `unavailable` when it cannot be read. */
    ci: (sha: string, parent: string) => Promise<CiResult>;
    /** How git is run (tests count the calls); `spawnSync` by default. */
    git?: (args: string[]) => string;
}

type MergedRef = { number: number; mergeSha: string; mergedAt: string; branch: string; author: string };

/** A first-parent commit on main, with every file it touched. */
interface MainCommit { sha: string; at: string; subject: string; files: string[] }

/** The outcome of one merged pull request as of now (or `until`), its follow-ups taken from main's log read once for the run. */
async function prOutcome(pr: MergedRef, options: OutcomeOptions, run: (args: string[]) => string, log: MainCommit[]): Promise<PrOutcome> {
    const now = options.until ? Date.parse(options.until) : Date.now();
    const windowEnd = new Date(Math.min(Date.parse(pr.mergedAt) + options.windowDays * DAY_MS, now)).toISOString();
    const closed = Date.parse(pr.mergedAt) + options.windowDays * DAY_MS <= now;
    const files = lines(run(['diff', '--name-only', `${pr.mergeSha}^1`, pr.mergeSha]));
    const followUps = followUpsOf(log, pr, files, windowEnd);
    const revert = followUps.find(f => revertsPr(f.subject, pr));
    const ci = await options.ci(pr.mergeSha, `${pr.mergeSha}^1`);
    return {
        pr: pr.number, mergeSha: pr.mergeSha, mergedAt: pr.mergedAt, branch: pr.branch, author: pr.author, files, ci, followUps,
        ...(revert ? { reverted: { sha: revert.sha, subject: revert.subject } } : {}),
        windowEnd,
        settled: closed && (ci === 'success' || ci === 'failure' || ci === 'none'),
        checkedAt: new Date(now).toISOString(),
    };
}

/** The commits after the merge on main's first-parent history, up to the window's end, that touched any of the pull request's files. */
function followUpsOf(log: MainCommit[], pr: MergedRef, files: string[], windowEnd: string): FollowUp[] {
    const wanted = new Set(files);
    const merged = log.findIndex(c => c.sha === pr.mergeSha);
    // The merge itself is in the log (it is read from a day before the earliest merge); without it, time decides.
    const after = merged >= 0 ? log.slice(merged + 1) : log.filter(c => c.at > pr.mergedAt);
    return after.filter(c => c.at <= windowEnd).flatMap(c => {
        const touched = c.files.filter(file => wanted.has(file));
        return touched.length ? [{ sha: c.sha, at: c.at, subject: c.subject, files: touched, fix: FIX.test(c.subject) }] : [];
    });
}

/**
 * Main's first-parent history between two times, oldest first, with each commit's files: read once for every pull
 * request a run brings up to date (their windows overlap). The files are matched in code, not passed to git: a large
 * pull request's paths would pass the command-line limit (about 32 KB on Windows).
 */
function mainLog(run: (args: string[]) => string, mainRef: string, since: string, until: string): MainCommit[] {
    const out = run(['log', '--first-parent', '--name-only', '--format=%x00%H%x09%cI%x09%s', `--since=${since}`, `--until=${until}`, mainRef]);
    return out.split('\0').filter(Boolean).flatMap(block => {
        const [header, ...rest] = block.split('\n');
        const [sha, at, ...subject] = header.split('\t');
        return sha && at ? [{ sha, at, subject: subject.join('\t'), files: rest.map(line => line.trim()).filter(Boolean) }] : [];
    }).reverse();
}

/**
 * The CI result for a merge commit from all its check runs, every page (a big matrix runs more than 100: a failure on
 * page two must not read as success). A run that failed is counted only when the same check did not fail on the commit
 * before the merge, read only then: on a main branch where a check is often red, "any run failed" says nothing about the
 * pull request. Any error is `unavailable`, never a throw.
 */
export function checkRunsCi(cwd: string, exec: Exec, env?: Record<string, string>): (sha: string, parent: string) => Promise<CiResult> {
    const runs = async (sha: string): Promise<CheckRun[] | undefined> => {
        try {
            const read = await exec('gh', ['api', '--paginate', `repos/{owner}/{repo}/commits/${sha}/check-runs?per_page=100`, '--jq', '[.check_runs[] | {name, status, conclusion}]'], { cwd, timeoutMs: GH_TIMEOUT_MS, ...(env ? { env } : {}) });
            if (read.exitCode !== 0) return undefined;
            // One array per page; unlike parseJsonArrays, output that does not parse is unavailable here, never an empty "none" that would settle.
            return JSON.parse(`[${read.stdout.trim().replace(/\]\s*\[/g, '],[')}]`).flat();
        } catch {
            return undefined;
        }
    };
    return async (sha, parent) => {
        const merge = await runs(sha);
        if (!merge) return 'unavailable';
        const failed = merge.filter(failedRun);
        if (failed.length === 0) return ciFrom(merge);
        const before = await runs(parent);
        if (!before) return 'unavailable';
        const redBefore = new Set(before.filter(failedRun).map(r => r.name));
        return failed.some(r => !redBefore.has(r.name)) ? 'failure' : ciFrom(merge.filter(r => !failedRun(r)));
    };
}

interface CheckRun { name?: string; status?: string; conclusion?: string | null }

function failedRun(run: CheckRun): boolean {
    return run.conclusion === 'failure' || run.conclusion === 'timed_out';
}

/** With no new failure: a run still going keeps it pending; cancelled and skipped runs say nothing. */
function ciFrom(runs: CheckRun[]): CiResult {
    if (!Array.isArray(runs) || runs.length === 0) return 'none';
    if (runs.some(r => r.status !== 'completed')) return 'pending';
    return runs.some(r => r.conclusion === 'success') ? 'success' : 'none';
}

interface OutcomeStore { version: 1; outcomes: Record<string, PrOutcome> }

export function readPrOutcomes(cwd: string): OutcomeStore {
    try {
        const parsed = JSON.parse(fs.readFileSync(sharedFile(cwd, OUTCOMES_FILE), 'utf8'));
        return parsed?.version === 1 && parsed.outcomes && typeof parsed.outcomes === 'object' ? parsed : { version: 1, outcomes: {} };
    } catch {
        return { version: 1, outcomes: {} };
    }
}

/**
 * Brings the store up to date for these merged pull requests: a settled record is kept as it is, anything else is read
 * again. The branch's thread (when this machine has one) gets a `merge` event the first time and an `outcome` event when
 * the record settles. Stops at `deadline` (ms since epoch) and says so: what was read is kept.
 */
export async function updatePrOutcomes(cwd: string, prs: MergedRef[], options: OutcomeOptions & { deadline?: number }): Promise<{ outcomes: PrOutcome[]; read: number; stopped?: string }> {
    const store = readPrOutcomes(cwd);
    const result: PrOutcome[] = [];
    const run = options.git ?? ((args: string[]) => git(cwd, args));
    let read = 0;
    let stopped: string | undefined;
    const now = options.until ? Date.parse(options.until) : Date.now();
    const fresh = (outcome: PrOutcome | undefined) => !!outcome && (outcome.settled || now - Date.parse(outcome.checkedAt) < RECHECK_MS);
    // Oldest merge first: those are the ones whose windows close, so a run cut short by the deadline still moves records
    // towards settled instead of reading the newest, still-open ones again and again.
    const pending = prs.filter(pr => pr.mergeSha && !fresh(store.outcomes[pr.mergeSha])).sort((a, b) => (a.mergedAt < b.mergedAt ? -1 : 1));
    // Main's log once, across every pull request to read: from a day before the earliest merge (so each merge commit is in
    // it) to the latest window's end, bounded at both ends.
    const log = pending.length ? mainLog(run, options.mainRef,
        new Date(Math.min(...pending.map(pr => Date.parse(pr.mergedAt))) - DAY_MS).toISOString(),
        new Date(Math.min(now, Math.max(...pending.map(pr => Date.parse(pr.mergedAt))) + options.windowDays * DAY_MS)).toISOString()) : [];
    for (const pr of pending) {
        if (options.deadline !== undefined && Date.now() > options.deadline) {
            stopped = `read deadline reached after ${read} pull request(s); run again to read the rest`;
            break;
        }
        const known = store.outcomes[pr.mergeSha];
        const outcome = await prOutcome(pr, options, run, log);
        read++;
        if (!known) appendBranchEvent(cwd, pr.branch, { kind: 'merge', pr: pr.number, merge_sha: pr.mergeSha, merged_at: pr.mergedAt });
        if (outcome.settled) appendBranchEvent(cwd, pr.branch, { kind: 'outcome', pr: pr.number, ci: outcome.ci, follow_ups: outcome.followUps.length, fixes: outcome.followUps.filter(f => f.fix).length, reverted: !!outcome.reverted });
        store.outcomes[pr.mergeSha] = outcome;
    }
    // In the order asked for: every record known for these pull requests, read now or kept.
    for (const pr of prs) if (pr.mergeSha && store.outcomes[pr.mergeSha]) result.push(store.outcomes[pr.mergeSha]);
    writeJsonAtomic(sharedFileToWrite(cwd, OUTCOMES_FILE), store);
    return { outcomes: result, read, ...(stopped ? { stopped } : {}) };
}

function git(cwd: string, args: string[]): string {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
    return result.status === 0 ? result.stdout : '';
}

function lines(text: string): string[] {
    return text.split('\n').map(line => line.trim()).filter(Boolean);
}
