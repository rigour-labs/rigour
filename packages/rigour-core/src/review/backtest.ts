/**
 * Backtest: run the review on a commit a person reviewed, with that review hidden, and score what
 * Rigour reports against the points the person made. The ledger (`.rigour/backtest.json`) holds,
 * per round, the reviewed commit, the base it was reviewed against, when the review was posted,
 * the reviewer's points (each a file pattern plus a line window or a text pattern) and code the
 * reviewer called good (a blocking finding there is a false block).
 *
 * A point counts as caught only when a BLOCKING finding matches it. A match in an advisory note
 * is shown as "noted" and still counted as missed: nothing advisory stops a push. Each round runs
 * in a detached worktree under the git directory, so the repository and its branches stay as they
 * are, and the findings reported are kept beside the score so a pattern can be checked.
 */
import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import type { Config, Failure } from '../types/index.js';
import { branchBase } from '../gates/logic-drift-git-base.js';
import { reviewChange } from './review.js';
import { defaultExec, runReviewer, type Exec, type OpenItem, type Progress } from './reviewer.js';
import { reviewerInputs } from './reviewer/context.js';
import { formatJudges, judgedFrom, type JudgeCatches, type JudgeRun } from './backtest-judges.js';
import { linkDependencies } from './backtest-deps.js';
import { configAtCommit, formatReplay, lessonsEnvIgnored, notIsolated, replayMoment, type Replay } from './backtest-replay.js';
import { backtestJudgeHomes } from './reviewer/judge-isolation.js';
import { readLessons } from '../review-learning/lessons.js';
import { withLessonCutoff } from '../review-learning/lesson-cutoff.js';
import { sharedStateDir } from '../utils/local-state.js';

const Match = z.object({
    /** A regular expression over the finding's file path. */
    file: z.string(),
    /** A line window at the reviewed commit: a finding inside it matches. */
    lines: z.tuple([z.number().int().positive(), z.number().int().positive()]).optional(),
    /** A regular expression over the finding's text; the alternative for a point with no line. */
    text: z.string().optional(),
    /** Left by `rigour backtest init` on a row a person still has to complete. */
    needs: z.string().optional(),
});
const Point = Match.extend({ id: z.string().min(1), point: z.string().min(1) });
const Round = z.object({
    id: z.string().min(1),
    commit: z.string().min(7),
    base: z.string().min(1),
    /** When the human review was posted: the reviewer sees nothing from then on. */
    reviewed_at: z.string().optional(),
    /** The head a person approved: `reviewed_at` is the approval, and the reviewer sees it (it closes the points before it). */
    approved: z.boolean().optional(),
    pr: z.number().int().positive().optional(),
    points: z.array(Point),
    must_not_flag: z.array(Match).default([]),
});
export const LedgerSchema = z.object({ rounds: z.array(Round).min(1) });
export type Ledger = z.infer<typeof LedgerSchema>;
export type LedgerRound = z.infer<typeof Round>;
export type LedgerPoint = z.infer<typeof Point>;
type LedgerMatch = z.infer<typeof Match>;

export const LEDGER_PATH = '.rigour/backtest.json';

/** A finding as the score sees it, from a gate or the reviewer. */
export interface BacktestItem {
    gate: string; file: string; line: number | undefined; text: string; blocking: boolean;
    /** Findings a panel's judges grouped under this one: a point any of them makes is caught, and it is one block. */
    also?: Array<{ file: string; line: number | undefined; text: string }>;
    /** The reviewer's own point, with its quote found in the code: what it would block, a should-fix, a review point. */
    shown?: true;
}

export interface PointOutcome extends Pick<LedgerPoint, 'id' | 'point'> {
    caught: boolean;
    /** Matched by an advisory note only: visible, but it would not have stopped the push. */
    noted: boolean;
    by?: string;
}
export interface RoundResult {
    round: string;
    head: string;
    base: string;
    points: PointOutcome[];
    falseBlocks: BacktestItem[];
    /** Blocking findings that match no point and no must_not_flag row: scored neither way. */
    unadjudicated: number;
    /** `pass`, `pass (N unadjudicated)` or `fail`: a pass never hides what was not scored. */
    status: string;
    items: BacktestItem[];
    durationMs: number;
    /** Why the reviewer gave no verdict, when it ran. */
    reviewerError?: string;
    /** What the reviewer's runs cost, when it ran and reported dollars. */
    costUsd?: number;
    /** With two or more judges: the ledger points each raised on its own, and the round's runs and cost. */
    judges?: JudgeCatches;
    /** What the round ran with besides the commit's code: settings, dependencies, lessons and judges, each the commit's or today's. */
    replay?: Replay;
}

export interface BacktestOptions {
    round?: string;
    reviewer?: boolean;
    exec?: Exec;
    progress?: Progress;
    /** The prompt the judges are given, with every point reported (backtest-prompts.ts compares them). */
    prompt?: 'steps' | 'short';
    /** Produces the findings for a worktree; tests replace it. */
    collect?: (worktree: string, round: LedgerRound, config: Config, prompt?: 'steps' | 'short') => Promise<Collected>;
    /** Run every round on this checkout's dependencies, not the commit's (`--share-deps`). */
    shareDeps?: boolean;
    /** Review every round with today's settings, not the commit's rigour.yml (`--config-now`). */
    configNow?: boolean;
    /** The file -c named: every round reviews with it as it is today. */
    configFile?: string;
    /** Install the commit's dependencies with your whole environment, registry credentials included (`--deps-env`). */
    depsEnv?: boolean;
}

export function loadLedger(cwd: string): Ledger {
    const file = path.join(cwd, LEDGER_PATH);
    if (!fs.existsSync(file)) throw new Error(`no ledger at ${LEDGER_PATH}: run \`rigour backtest init --pr <number>\` or write one (docs/BACKTEST.md)`);
    const parsed = LedgerSchema.safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
    if (!parsed.success) throw new Error(`${LEDGER_PATH} is not a ledger: ${parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    const problems = ledgerProblems(parsed.data);
    if (problems.length) throw new Error(`${LEDGER_PATH} has rows a person still has to complete:\n  ${problems.join('\n  ')}`);
    return parsed.data;
}

/** Rows that cannot match anything: no file pattern, neither a line window nor a text pattern, or a scaffold mark. */
export function ledgerProblems(ledger: Ledger): string[] {
    const problems: string[] = [];
    for (const round of ledger.rounds) {
        const rows: Array<[string, LedgerMatch]> = [...round.points.map((p): [string, LedgerMatch] => [p.id, p]), ...round.must_not_flag.map((m, i): [string, LedgerMatch] => [`must_not_flag[${i}]`, m])];
        for (const [name, row] of rows) {
            if (row.needs) problems.push(`${round.id} ${name}: needs ${row.needs}`);
            else if (!row.file) problems.push(`${round.id} ${name}: no file pattern`);
            else if (!row.lines && !row.text) problems.push(`${round.id} ${name}: needs a line window or a text pattern`);
            else if (!valid(row.file) || (row.text !== undefined && !valid(row.text))) problems.push(`${round.id} ${name}: not a regular expression`);
        }
    }
    return problems;
}

function valid(pattern: string): boolean {
    try {
        new RegExp(pattern, 'i');
        return true;
    } catch {
        return false;
    }
}

export async function runBacktest(cwd: string, config: Config, ledger: Ledger, options: BacktestOptions = {}): Promise<RoundResult[]> {
    const rounds = options.round ? ledger.rounds.filter(r => r.id === options.round) : ledger.rounds;
    if (rounds.length === 0) throw new Error(`no round "${options.round}" in ${LEDGER_PATH}: ${ledger.rounds.map(r => r.id).join(', ')}`);
    const exec = options.exec ?? defaultExec;
    const progress = options.progress ?? (() => undefined);
    const results: RoundResult[] = [];
    for (const round of rounds) {
        const result = await runRound(cwd, config, round, options, { exec, progress });
        record(cwd, result, options.prompt);
        results.push(result);
    }
    return results;
}

/** One round in the worktree at its commit, with the commit's settings and dependencies and the lessons as of its review. */
async function runRound(cwd: string, today: Config, round: LedgerRound, options: BacktestOptions, { exec, progress }: { exec: Exec; progress: Progress }): Promise<RoundResult> {
    const started = Date.now();
    const worktree = await worktreeFor(cwd, round.commit, exec);
    const head = (await exec('git', ['rev-parse', 'HEAD'], { cwd: worktree, timeoutMs: GIT_TIMEOUT_MS })).stdout.trim();
    progress(`backtest ${round.id}: ${head.slice(0, 9)} against ${round.base}${round.reviewed_at ? `, reviews hidden from ${reviewsHiddenFrom(round)}` : ''}`);
    const stale = await staleBase(worktree, head, round.base, exec);
    if (stale) progress(`backtest ${round.id}: warning: ${stale}`);
    const dependencies = await linkDependencies(cwd, worktree, { share: options.shareDeps, fullEnv: options.depsEnv, exec });
    const { config, source } = configAtCommit(worktree, { today, cwd, now: options.configNow, file: options.configFile });
    const moment = await replayMoment(worktree, round.reviewed_at, exec);
    const envIgnored = lessonsEnvIgnored();
    if (envIgnored) progress(`backtest ${round.id}: ${envIgnored}`);
    const collect = options.collect ?? ((tree, r, c) => collectItems(tree, r, c, options, exec, progress));
    return withLessonCutoff(worktree, moment.at, async lessons => {
        readLessons(worktree); // the report counts what the cutoff left out even when nothing in the round reads lessons
        const { items, reviewerError, judged, costUsd, judgesNotIsolated } = await collect(worktree, round, config, options.prompt);
        const replay: Replay = { asOf: `${moment.at} (${moment.why})`, config: source, dependencies, lessons: { ...lessons }, ...(envIgnored ? { lessonsEnvIgnored: envIgnored } : {}), ...(judgesNotIsolated?.length ? { judgesNotIsolated } : {}) };
        return { ...score(round, head, items, Date.now() - started, reviewerError), ...(judged ? { judges: judgeCatches(round, judged) } : {}), ...(costUsd !== undefined ? { costUsd } : {}), replay };
    });
}

/**
 * Why a round's base would review main's own commits as the branch's: the head already contains a newer
 * main than the base (the branch merged main in), so the diff from the base carries everything main did since.
 */
async function staleBase(worktree: string, head: string, base: string, exec: Exec): Promise<string | undefined> {
    const mainRef = branchBase(worktree)?.mainRef;
    if (!mainRef) return undefined;
    const git = async (...args: string[]) => (await exec('git', args, { cwd: worktree, timeoutMs: GIT_TIMEOUT_MS })).stdout.trim();
    const [mergeBase, baseSha] = await Promise.all([git('merge-base', head, mainRef), git('rev-parse', `${base}^{commit}`)]);
    // A merged head is on main already: its merge-base with main is itself, and says nothing about the base.
    if (!mergeBase || !baseSha || mergeBase === baseSha || mergeBase === head) return undefined;
    // Only a base strictly older than that main is stale; a newer one means the local main ref is the stale thing.
    const older = await exec('git', ['merge-base', '--is-ancestor', baseSha, mergeBase], { cwd: worktree, timeoutMs: GIT_TIMEOUT_MS });
    if (older.exitCode !== 0) return undefined;
    return `the head already contains ${mainRef} up to ${mergeBase.slice(0, 9)}, so diffing from ${base} reviews main's own commits as the branch's; set the base to ${mergeBase.slice(0, 9)}`;
}

/** Every point caught, nothing the reviewer called good flagged, and a verdict when the reviewer ran. */
export function backtestPassed(results: RoundResult[]): boolean {
    return results.every(r => r.status !== undefined && r.status !== 'fail');
}

export function score(round: LedgerRound, head: string, items: BacktestItem[], durationMs: number, reviewerError: string | undefined): RoundResult {
    const points = round.points.map(point => {
        const hit = items.find(item => item.blocking && matches(point, item));
        const noted = !hit && items.some(item => !item.blocking && matches(point, item));
        return { id: point.id, point: point.point, caught: !!hit, noted, ...(hit ? { by: `${hit.gate} ${hit.file}${hit.line ? `:${hit.line}` : ''}` } : {}) };
    });
    // A head a person approved is code they called good as a whole: every block on it is a false block (backtest-init.ts).
    const falseBlocks = items.filter(item => item.blocking && (round.approved || round.must_not_flag.some(guard => matches(guard, item))));
    // An approved head's blocks are its false blocks above, never also unadjudicated.
    const unadjudicated = round.approved ? 0 : items.filter(item => item.blocking && ![...round.points, ...round.must_not_flag].some(row => matches(row, item))).length;
    const passed = points.every(p => p.caught) && falseBlocks.length === 0 && !reviewerError;
    const status = !passed ? 'fail' : unadjudicated ? `pass (${unadjudicated} unadjudicated)` : 'pass';
    return { round: round.id, head, base: round.base, points, falseBlocks, unadjudicated, status, items, durationMs, ...(reviewerError ? { reviewerError } : {}) };
}

/** The file pattern must match, then either the line window holds the finding's line or the text pattern matches its text. */
export function matches(row: LedgerMatch, item: BacktestItem): boolean {
    return [item, ...(item.also ?? [])].some(found => matchesOne(row, found));
}

function matchesOne(row: LedgerMatch, item: Pick<BacktestItem, 'file' | 'line' | 'text'>): boolean {
    if (!new RegExp(row.file, 'i').test(item.file)) return false;
    const inWindow = !!row.lines && item.line !== undefined && item.line >= row.lines[0] && item.line <= row.lines[1];
    const inText = row.text !== undefined && new RegExp(row.text, 'i').test(item.text);
    return inWindow || inText;
}

const GIT_TIMEOUT_MS = 60_000;

/** A detached worktree at the commit, under the git directory (shared by worktrees), reused on the next run. */
async function worktreeFor(cwd: string, commit: string, exec: Exec): Promise<string> {
    const common = (await exec('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, timeoutMs: GIT_TIMEOUT_MS })).stdout.trim();
    if (!common) throw new Error(`${cwd} is not a git repository`);
    const resolved = await exec('git', ['rev-parse', '--verify', `${commit}^{commit}`], { cwd, timeoutMs: GIT_TIMEOUT_MS });
    if (resolved.exitCode !== 0) {
        const reason = resolved.stderr.trim().split('\n').at(-1);
        throw new Error(`commit ${commit} is not in this repository (fetch the branch it was reviewed on)${reason ? `: git said "${reason}"` : ''}`);
    }
    // One worktree, moved from round to round: a checkout per commit filled the disk on a backtest of dozens of pull requests.
    const dir = path.join(common, 'rigour-backtest', 'checkout');
    const sha = resolved.stdout.trim();
    if (!fs.existsSync(path.join(dir, '.git'))) {
        fs.mkdirSync(path.dirname(dir), { recursive: true });
        const added = await exec('git', ['worktree', 'add', '--detach', dir, sha], { cwd, timeoutMs: 5 * GIT_TIMEOUT_MS });
        if (added.exitCode !== 0) throw new Error(`could not check out ${commit} for the backtest: ${added.stderr.trim()}`);
    } else {
        const moved = await exec('git', ['checkout', '-q', '--detach', '--force', sha], { cwd: dir, timeoutMs: 5 * GIT_TIMEOUT_MS });
        if (moved.exitCode !== 0) throw new Error(`could not check out ${commit} for the backtest: ${moved.stderr.trim()}`);
        // What the last round left behind (untracked files) must not reach this one; the dependencies link is chosen again (backtest-deps.ts).
        await exec('git', ['clean', '-q', '-fdx', '-e', 'node_modules'], { cwd: dir, timeoutMs: GIT_TIMEOUT_MS });
    }
    return dir;
}

interface Collected { items: BacktestItem[]; reviewerError?: string; judged?: JudgeRun; costUsd?: number; judgesNotIsolated?: string[] }

/** Which ledger points each judge raised itself, matched the way the score matches any finding. */
function judgeCatches(round: LedgerRound, judged: JudgeRun): JudgeCatches {
    const caught = Object.fromEntries(judged.judges.map(judge => [judge, round.points.filter(point => judged.raised.some(r => r.judge === judge && matches(point, { gate: `judge:${judge}`, file: r.file, line: r.line, text: r.text, blocking: true }))).map(p => p.id)]));
    return { judges: judged.judges, caught, points: round.points.map(p => p.id), runs: judged.runs, ...(judged.costUsd !== undefined ? { costUsd: judged.costUsd } : {}) };
}

async function collectItems(worktree: string, round: LedgerRound, config: Config, { reviewer, prompt }: BacktestOptions, exec: Exec, progress: Progress): Promise<Collected> {
    // A replayed commit is not the person's code: its committed or installed node_modules never runs in Rigour.
    const review = await reviewChange({ cwd: worktree, config, source: { mode: 'base', base: round.base }, typed: true, projectCode: false });
    const items = [
        ...review.findings.map(f => asItem(f, true)),
        ...[...review.advisory, ...review.contextFindings].map(f => asItem(f, false)),
    ];
    if (!reviewer) return { items };
    const judgeHome = path.join(path.dirname(worktree), 'judge-home');
    const judges = backtestJudgeHomes(judgeHome);
    const result = await runReviewer(worktree, round.base, config, exec, progress, { pr: round.pr, reviewsBefore: reviewsHiddenFrom(round), blind: round.pr === undefined, trigger: 'backtest', force: true, judgeHomes: judges.homes, ...(prompt ? { choice: { prompt }, findEverything: true, orchestrator: false } : {}), ...reviewerInputs(review) });
    if (result.outcome === 'unavailable' || result.outcome === 'skipped') return { items, reviewerError: result.reason ?? result.outcome };
    // The orchestrator, where the team requires it, gives its judges the steps whatever is asked: not the prompt this round is for.
    if (prompt === 'short' && result.mode?.prompt !== 'short') return { items, reviewerError: 'the team requires the orchestrator, which always uses the numbered steps' };
    const judgesNotIsolated = notIsolated(result.record, judgeHome, judges.notIsolated);
    // The reviewer behind each catch is part of the score, so the gate is `reviewer:<name>`.
    const asReviewerItem = (item: OpenItem, blocking: boolean, shown = blocking): BacktestItem => {
        const also = (item.locations ?? []).filter(l => l.issue).map(l => ({ file: l.file, line: l.line, text: l.issue! }));
        return { gate: `reviewer:${item.reviewer ?? result.reviewers[0]}`, file: item.file ?? '', line: item.line, text: [item.issue, item.consequence, item.evidence].filter(Boolean).join(' '), blocking, ...(also.length ? { also } : {}), ...(shown ? { shown } : {}) };
    };
    items.push(...result.items.map(i => asReviewerItem(i, true)), ...[...result.advisory, ...(result.reviewPoints ?? [])].map(i => asReviewerItem(i, false, true)), ...[...result.unverified, ...result.notes, ...result.disputed].map(i => asReviewerItem(i, false)));
    const judged = judgedFrom(result);
    return { items, judgesNotIsolated, ...(judged ? { judged } : {}), ...(result.costUsd !== undefined ? { costUsd: result.costUsd } : {}) };
}

function asItem(failure: Failure, blocking: boolean): BacktestItem {
    return { gate: failure.id, file: failure.files?.[0] ?? '', line: failure.line, text: [failure.title, failure.details, failure.hint].filter(Boolean).join(' '), blocking };
}

/** The score and every item reported, beside the worktrees, so a pattern that missed can be checked against what was there. */
function record(cwd: string, result: RoundResult, prompt?: string): void {
    try {
        const dir = path.join(sharedStateDir(cwd), 'backtest');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${result.round}-${result.head.slice(0, 12)}${prompt ? `-${prompt}` : ''}.json`), JSON.stringify(result, null, 2));
    } catch {
        // the score is printed either way
    }
}

export function formatBacktest(results: RoundResult[]): string {
    const lines: string[] = [];
    for (const r of results) {
        const caught = r.points.filter(p => p.caught).length;
        lines.push(`${r.round} at ${r.head.slice(0, 9)}: ${r.status}; ${caught}/${r.points.length} caught, ${r.falseBlocks.length} false block(s), ${r.unadjudicated} unadjudicated, ${r.items.length} finding(s), ${Math.round(r.durationMs / 1000)}s${byGate(r)}`);
        for (const p of r.points) lines.push(`  ${p.caught ? 'caught ' : p.noted ? 'noted  ' : 'MISSED '} ${p.id} ${p.point}${p.by ? ` (${p.by})` : p.noted ? ' (advisory only)' : ''}`);
        for (const f of r.falseBlocks) lines.push(`  FALSE   ${f.gate} ${f.file}${f.line ? `:${f.line}` : ''} ${f.text.slice(0, 100)}`);
        if (r.reviewerError) lines.push(`  NO VERDICT ${r.reviewerError}`);
        lines.push(...formatReplay(r.replay));
    }
    lines.push(unadjudicatedLine(results));
    return lines.join('\n') + formatJudges(results);
}

/** Blocking findings that match no point and no must_not_flag row, over every round. */
export function unadjudicatedTotal(results: RoundResult[]): number {
    return results.reduce((n, r) => n + r.unadjudicated, 0);
}

/** The summary's plain word on what the score did not count. */
export function unadjudicatedLine(results: RoundResult[]): string {
    return `${unadjudicatedTotal(results)} unadjudicated blocking finding(s): they match no point and no must_not_flag row, so they were not scored either way (neither a catch nor a false block).`;
}

/** Which gate (or the reviewer) caught what: `; caught by unused-export 2, reviewer 1`, so a rule is judged on its own rows. */
function byGate(result: RoundResult): string {
    const counts = new Map<string, number>();
    for (const p of result.points) if (p.by) counts.set(p.by.split(' ')[0], (counts.get(p.by.split(' ')[0]) ?? 0) + 1);
    return counts.size ? `; caught by ${[...counts].map(([gate, n]) => `${gate} ${n}`).join(', ')}` : '';
}

/** The moment the reviewer sees nothing from: the review itself for a round, and just after the approval for an approved head. */
function reviewsHiddenFrom(round: Pick<LedgerRound, 'reviewed_at' | 'approved'>): string | undefined {
    if (!round.reviewed_at || !round.approved) return round.reviewed_at;
    const at = Date.parse(round.reviewed_at);
    return Number.isNaN(at) ? round.reviewed_at : new Date(at + 1000).toISOString();
}
