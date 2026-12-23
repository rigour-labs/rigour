/**
 * The reviewer: a fresh, read-only review of a branch by the person's own coding-agent CLI, from
 * what a human reviewer works from (every human review on the pull request, the description, the
 * diff, the repository's rules), with four outcomes and nothing advisory:
 *   passed       no open item;
 *   findings     open items, each with file:line and a stable id;
 *   unavailable  no valid verdict (the CLI missing, an API error, a timeout, a malformed answer,
 *                the pull request unreachable): never a pass;
 *   skipped      no model was asked, because nobody will read this push yet (no pull request, a
 *                draft, a closed one) and `review.reviewer.when` is `ready_pr`; the commit still
 *                owes a review, and `rigour review --reviewer`, a backtest or `full` always review.
 *
 * The verdict is cached per commit under a fingerprint of every input (base, prompt, reviewers
 * and their versions, rules, description, every human review), so an unchanged commit is not
 * re-reviewed. After a full verdict on a branch, the next pushes get a delta review: the reviewer
 * sees the previous open items and only the commits since, and must carry or resolve (with
 * evidence) every one; an item it leaves out stays open. A full review runs again when the base
 * is merged in (with how main changed the files the branch imports), when a human review appears,
 * when the rules or reviewers change, after four deltas, or for a delta over 400 lines.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Config } from '../types/index.js';
import { runApiJudge } from './reviewer/api-judge.js';
import { leaveCheckoutOffPath } from '../utils/command-path.js';
import { ADAPTERS, apiVendor, isReviewerName, resolveAdapter, selectReviewers, vendorsOf, type Installed, type ReviewMode, type ReviewerName, type RunTrace, type Spend, type Tokens } from './reviewer/adapters.js';
import { defaultExec, GH_TIMEOUT_MS, githubEnv, type Exec, type Progress } from './reviewer/exec.js';
import { bodyAsOf, findPullRequest, ghFor, humanReviews, linesChanged, mergesBaseIn, rulesText, sha, type HumanReviews, type PullRequest } from './reviewer/inputs.js';
import { mergeImpact } from './reviewer/merge-impact.js';
import { applyPanel, parseAnswers, runPanel, type PanelItem } from './reviewer/panel.js';
import { beforeAnswerFormat, crossExamPrompt, deltaBlock, FIND_EVERYTHING_KEY, goalStep, instructionsBlock, mergeBlock, PROMPT_VERSION, SHORT_PROMPT_KEY, renderPrompt, reviewSteps } from './reviewer/prompt.js';
import { instructionsCaveats, instructionsKey, readInstructions } from './reviewer/instructions.js';
import { isCi, judgeRunCodeRefusal, runCodeAllowed, runCodeModel, runCodeUnset, runInCopy } from './reviewer/run-code.js';
import { codexHomeOf, sweepCliLeftovers } from './reviewer/cli-leftovers.js';
import { judgeRefusal, readOnlyConfig } from './reviewer/codex-model.js';
import { copyPool, MAX_COPIES, type CopyPool } from './reviewer/copy-pool.js';
import { copyCaveats, copySizeRefusal } from './reviewer/copy-size.js';
import { baseRunCode, runCodeBase } from './reviewer/run-code-base.js';
import { changedUnits, coverageStep, followUpPrompt, unaccounted, unitLabel, unitsText, type ChangedUnit, type Coverage } from './reviewer/coverage.js';
import { BASELINE_MIN_SINGLES, focusBlock, judgesTogether, passLimit, runPasses, SPECIALISTS, SPECIALISTS_KEY } from './reviewer/orchestrator.js';
import { chooseRoute, roomFor, routeLine, ROUTES_KEY, routesTogether, type RouteRecord, type RouteSettings } from './reviewer/routing.js';
import { isMigration, parseHunks, reviewable, skipped, touchesData, type Pass } from './reviewer/triage.js';
import type { TierDecision } from './reviewer/tiering.js';
import { PANEL_KEY, type Answer } from './reviewer/panel.js';
import { hostToolsEnv, serveHostTools, TAKES_HOST_TOOLS, type HostTools } from './reviewer/host-tools.js';
import { hostContextBlock, hostContextCaveats, hostContextKey, hostContextRecord, readHostContext, type HostContextInput, type HostContextRecord } from './reviewer/host-context.js';
import { checksOf, judgesNamed, limitedJudges, rankJudges, untilText, usageLimit } from './reviewer/judge-record.js';
import { SECOND_LOOK_KEY, secondLook, secondLookPrompt, type SecondLook } from './reviewer/second-look.js';
import { modelGoalItems, parseGoal } from '../goal/goal.js';
import { resolveSwitch } from '../switches.js';
import { resolveReviewer, type ResolvedReviewer, type RunChoice, type Source } from './reviewer/settings.js';
import { VerdictStore } from './reviewer/store.js';
import { capOrigin, MIN_RUN_USD, overBudget, reviewBudget } from './reviewer/caps.js';
import { pricedAnswer, unpricedCaveat } from './reviewer/judge-cost.js';
import { trackUsage } from '../telemetry/telemetry.js';
import { reviewerUsage } from './reviewer/usage.js';
import { buildContext, dismissedAs, lessonsApplied, readReviewDismissals, relatedDocs, type ReviewDismissal } from './reviewer/context.js';
import { buildRecord, type ReviewRecord } from './reviewer/record.js';
import { account, NO_PRIOR_CHECKS, attachServedRules, changedLinesOf, checkoutSearch, checkoutVerifier, carryResolved, evidenceTouched, mergeVerdicts, parseVerdict, type Accounting, type OpenItem, type PriorChecks, type PriorPoint, type Verdict } from './reviewer/verdict.js';
import { judgeUnset } from './reviewer/judge-env.js';
import { acceptanceCriteria, descriptionHash, goalAnswers, lessonAnswers, type GoalAnswer, type LessonAnswers } from './reviewer/answers.js';
import { confirmingVerifier, redactDeep, redactionCaveat, storedVerifier } from './reviewer/redact.js';
import { copyPrefix, reviewWorkDir, sweepStaleCopies } from './reviewer/throwaway-copy.js';
import { onTermination } from './reviewer/on-termination.js';
import { emptyAnswer, insideAgentNote } from './reviewer/judge-empty.js';
import { hintIn, judgeFailureHint, withFailureHint } from './reviewer/judge-failure.js';
import { judgeIsolation, withJudgeHome, type JudgeHomes, type JudgeIsolation } from './reviewer/judge-isolation.js';
import { offlineReviewerRefusal } from './reviewer/reviewer-endpoint.js';
import { ghOfflineRefusal } from '../utils/github-offline.js';
import { apiAddressRefusal } from './config-at-base.js';
import { appliedProfile } from '../utils/profile.js';
import { appendTaskEvent } from '../task/thread.js';
import type { CoveredLesson } from './settled-checks.js';

export { defaultExec, githubEnv, githubReader, githubToken, parseJsonArrays, type Exec, type Progress } from './reviewer/exec.js';
export { itemLine, type OpenItem } from './reviewer/verdict.js';

export type ReviewerOutcome = 'passed' | 'findings' | 'unavailable' | 'skipped';

export interface ReviewerOptions {
    /** For tests: what the API judge calls instead of fetch. */
    fetch?: typeof fetch;
    /** The pull request to read when the checkout is detached (a backtest). */
    pr?: number;
    /** ISO time: a review or comment posted from then on is not shown to the reviewer (a backtest). */
    reviewsBefore?: string;
    /** No pull request at all: the commit is reviewed alone, with no human review or description, and GitHub is never asked (`rigour review --reviewer --blind`, or a backtest round that names no pull request). */
    blind?: boolean;
    /** At push the ready-pull-request rule applies; a review command or a backtest always reviews. */
    trigger?: 'push' | 'review' | 'backtest';
    /** Two vendors over the whole branch, never a delta: the step before requesting a human review. */
    full?: boolean;
    /** This run's own choice of mode and panel, the nearest layer of the settings (reviewer/settings.ts). */
    choice?: RunChoice;
    /** Review again even when a verdict for these inputs is cached. */
    force?: boolean;
    /** Deterministic hints (a nested scan, a property that only leaves through serialisation): candidates for the reviewer to confirm. */
    hints?: string;
    /** What Rigour's checks already found on this change: settled, so no judge spends a turn finding it again. */
    checks?: string[];
    /** Lessons the team's compiled checks covered on this change (review.ts): left out of the judge's lessons, and said so. */
    covered?: CoveredLesson[];
    /** Where the team's state lives (.rigour: dismissals, reviewed functions) when cwd is a worktree that lacks it. */
    stateRoot?: string;
    /** The branch the commit was pushed from, when reviewing it in a detached worktree (background.ts). */
    branch?: string;
    /** This run's choice for the goal check (`--goal` / `--no-goal`), the nearest layer of switches.ts. */
    goal?: boolean;
    /** This run's choice for the orchestrator (`--orchestrator` / `--no-orchestrator`), the nearest layer of switches.ts. */
    orchestrator?: boolean;
    /** A backtest's judge homes (judge-isolation.ts), for judges no profile already isolates. */
    judgeHomes?: JudgeHomes;
    /** An independent review's base (`--independent --base`): the team's review instructions are read there, and no judge runs code. */
    trustedRef?: string;
    /** `--ci`: no judge runs code (CI and GITHUB_ACTIONS say so too). */
    ci?: boolean;
    /** `--independent`: no judge runs code. */
    independent?: boolean;
    /** What the host adds for the judges: a file of facts and related repositories, named by the command only (reviewer/host-context.ts). */
    context?: HostContextInput;
    /** `--find-everything`: every real point is reported, no cap applies, and the host decides what blocks. */
    findEverything?: boolean;
}

export interface ReviewerResult {
    outcome: ReviewerOutcome;
    /** Asked to find everything: `items` are what Rigour would block, and nothing here blocks. */
    everything?: boolean;
    /** What blocks: every open item, with a stable id. */
    items: OpenItem[];
    /** Items naming code the checkout does not have: shown, never a block. */
    unverified: OpenItem[];
    /** Previous open items resolved since the last verdict, with the evidence. */
    resolved: Accounting['resolved'];
    /** Non-blocking human points still open: answered in the reply, not held against the push. */
    answerInReply: PriorPoint[];
    /** Findings with no wrong outcome and no cost: shown, never a block. */
    notes: OpenItem[];
    /** Should-fixes with a verified quote: shown, capped, never a block. */
    advisory: OpenItem[];
    /** Review points (review.review_points): what to change though nothing breaks, quote verified, never a block, at most review.max_review_points. */
    reviewPoints?: OpenItem[];
    /** Review points past the cap: counted, not shown. */
    reviewPointsHidden?: number;
    /** Verified review points about code the change does not touch: counted, not shown. */
    reviewPointsOutside?: number;
    /** Panel findings without a majority: shown, never a block, not carried to the next round. */
    disputed: OpenItem[];
    /** Panel findings refuted with evidence: logged, never a block. */
    dropped: OpenItem[];
    /** Findings the team dismissed as not a bug (`rigour dismiss <id>`), raised again: shown, never a block. */
    dismissed: OpenItem[];
    /** The panel's decision on every finding, with each judge's call: what a later re-scoring fits on. */
    panel?: PanelItem[];
    /** Why there is no verdict (unavailable) or why none was sought (skipped). */
    reason?: string;
    /** Reviewed without pull request context: no pull request lookup, description or human reviews (`--blind`). */
    blind?: boolean;
    reviewers: ReviewerName[];
    scope?: 'full' | 'delta';
    why?: string;
    costUsd?: number;
    /** What every run of this fresh review reported costing, failed runs included: the number its cost row and its thread event carry. */
    spentUsd?: number;
    /** A verdict reused for the same content reviewed on another commit: nothing ran. */
    cache?: 'content';
    /** The repository's own rules the judge answered, and how. */
    rules?: { checked: number; followed: number; broken: number; notApplicable: number };
    /** The record of this review (record.ts) and where it is kept, beside the verdict. */
    record?: ReviewRecord;
    /** The team's lessons the judge said this change repeats, by id: what the outcome loop reads against a lesson (review-learning/outcome-evidence.ts). */
    lessonsApplied?: string[];
    /** How much of the change the reviewer accounted for, unit by unit (reviewer/coverage.ts); absent when coverage is off. */
    coverage?: Coverage;
    recordPath?: string;
    /** Tokens every run reported, summed: the only measure of a CLI that reports no dollars (Codex). */
    tokens?: Tokens;
    /** Whether the team lets people dismiss these findings (review.reviewer.dismissals). */
    dismissable?: boolean;
    /** Agent runs behind this verdict: one per judge, plus each cross-examination. */
    runs?: number;
    /** The mode asked for, the one that ran, where the choice came from, and why it ran with fewer judges. */
    mode?: ModeRecord;
    cached: boolean;
    /** The latest human review it worked from (`<login>, <date> (<n> reviews)`). */
    previousReview?: string;
    pr?: number;
    /** The pull request's title, when one was read. */
    prTitle?: string;
    /** The acceptance criteria ("Done when" items, and the files each names) of the description it read; absent when it read none. */
    criteria?: Array<{ text: string; paths: string[] }>;
    /** Every judge's answer per declared goal item (step 12), with whether its quote checked out; present when the goal check was on. */
    goal?: GoalAnswer[];
    /** How many distinct team lessons the judges answered repeated, or not repeated. */
    lessonAnswers?: LessonAnswers;
    /** A verdict stored by an earlier run (reviewer/stored.ts), with the hash of the description it was built from, if it kept one. */
    stored?: { bodySha256?: string };
}

export interface ModeRecord {
    asked: 'single' | 'cross' | 'full' | 'panel' | 'orchestrator';
    /** `none` when the review ended before any judge ran (unavailable or skipped); `degraded` or the reason says why. */
    ran: 'single' | 'cross' | 'full' | 'panel' | 'orchestrator' | 'none';
    /**
     * With the orchestrator: the specialists triage picked, the passes that returned and those that did not (by label),
     * each pass (its parts, its slice, whether it read beyond the slice: null without a trace), why the plan is what it
     * is when the change was over the judge's limit or the caps, why it fell back to one judge if it did, and `none`
     * when there was nothing for a model to review.
     */
    specialists?: {
        selected: string[]; returned: string[]; missing: string[];
        /** `judge` when more than one judge made the passes. */
        passes: Array<{ specialists: string[]; hunks: number; chars: number; readBeyondSlice: boolean | null; judge?: ReviewerName }>;
        /** The most diff one pass could be given, and the judge it came from (orchestrator.ts passLimit). */
        limit: { judge: ReviewerName; chars: number };
        plan?: string; fallback?: string; none?: string;
        /** With the team's review instructions served: whether every pass's prompt carried them in full. */
        instructionsEveryPass?: boolean;
    };
    source: Source;
    /** Why fewer judges ran than were asked for. */
    degraded?: string;
    /** Nearer choices that were not applied, such as a user turning off a panel the team requires. */
    refused?: string[];
    /** Installed judges this profile does not run, each with why and how to let it (reviewer/judge-isolation.ts). */
    skipped?: string[];
    /** With escalate: risk, why this review got one judge or all of them. */
    escalation?: string;
    /** With cheap-model-first tiering on: the tier, why, and whether it turned itself off or escalated (reviewer/tiering.ts). */
    tier?: TierDecision;
    /** With `escalate: risk`, tiering or the orchestrator on: the route this change took and why, in one place (reviewer/routing.ts). */
    route?: RouteRecord;
    /** The team's review instructions (review.reviewer.instructions): the file, where it was read, its hash, and whether the judges got it. */
    instructions?: { path: string; from: string; hash?: string; served: boolean };
    /** What the review says about how its judges ran (instructions not served or cut, run_code refused): shown, never hidden. */
    caveats?: string[];
    /** With review.reviewer.second_look on and something that would block: how many findings were looked at again, and disproved. */
    secondLook?: SecondLook['record'];
    /** The judges that ran code in a throwaway copy (review.reviewer.run_code). */
    ranCode?: ReviewerName[];
    /** `short` when the judges were given the short prompt (review.reviewer.prompt). */
    prompt?: 'short';
    /** What the host added for the judges: names, hashes and commits, never the facts themselves. */
    context?: HostContextRecord;
}

/** One thing the review found, and how sure Rigour is of it: what a host that decides for itself reads. */
export interface ReportedPoint extends OpenItem {
    /**
     * `blocking`, `should`, `review`: quoted, and the quote is in the code; what Rigour would block, show, or suggest.
     * `note`: a working step, an opinion, or about code the change did not touch. `disputed`: another look did not agree.
     * `unverified`: its quote is not in the code. `dismissed`: the team said before that it is not a bug.
     */
    tier: 'blocking' | 'should' | 'review' | 'note' | 'disputed' | 'unverified' | 'dismissed';
}

/** Everything one review found, in one list, the surest first. */
export function everyPoint(result: ReviewerResult): ReportedPoint[] {
    const tiers: Array<[ReportedPoint['tier'], OpenItem[]]> = [['blocking', result.items], ['should', result.advisory], ['review', result.reviewPoints ?? []], ['note', result.notes], ['disputed', [...result.disputed, ...result.dropped]], ['unverified', result.unverified], ['dismissed', result.dismissed]];
    return tiers.flatMap(([tier, items]) => items.map(item => ({ tier, ...item })));
}

/** Findings and no verdict stop a push; a skipped review does not, and is reported as owed. */
export function reviewerBlocks(result: ReviewerResult): boolean {
    return (result.outcome === 'findings' && !result.everything) || result.outcome === 'unavailable';
}

const PROGRESS_EVERY_MS = 60_000;
const MAX_DELTAS = 4;
const MAX_DELTA_LINES = 400;

/** The reviewer, and one anonymous usage event for what it did (only when the person opted in to telemetry). */
export async function runReviewer(cwd: string, base: string, config: Config, exec: Exec = defaultExec, progress: Progress = message => process.stderr.write(`${message}\n`), options: ReviewerOptions = {}): Promise<ReviewerResult> {
    leaveCheckoutOffPath(cwd);
    // Nothing a judge said leaves unredacted: a failed run's reason quotes its output, and so can a progress line.
    const result = redactedResult(withoutPrMarked(await review(cwd, base, config, exec, message => progress(redactDeep(message).value), options), options));
    const trigger = options.trigger ?? (options.reviewsBefore ? 'backtest' : 'review');
    await trackUsage('reviewer_completed', reviewerUsage(result, trigger));
    // On the task's thread, unless it replays history: a backtest's worktree is not anyone's task.
    if (trigger !== 'backtest' && result.outcome !== 'skipped') appendTaskEvent(cwd, {
        kind: 'review', trigger, outcome: result.outcome, blocking: result.items.length, should_fix: result.advisory.length,
        ...(options.checks ? { checks: options.checks.length } : {}),
        ...(result.pr ? { pr: result.pr } : {}),
        ...(result.prTitle ? { pr_title: result.prTitle } : {}),
        ...(result.lessonsApplied ? { lessons_applied: result.lessonsApplied } : {}),
        ...(result.record ? { integrity: result.record.integrity, judges: result.record.judges.map(j => j.reviewer) } : {}),
        // Every run this review made, failed ones included: the same dollars as its cost row (the savings ledger).
        ...(result.spentUsd !== undefined ? { cost_usd: result.spentUsd } : {}),
        // Marks that cost_usd is on that basis: an earlier event's cost_usd missed failed runs and repeated a cached verdict's.
        cost_basis: 'runs',
    });
    return result;
}

/** The result with any secret left in it redacted (a failed run's reason), said once as the verdict's own count is. */
function redactedResult(result: ReviewerResult): ReviewerResult {
    const safe = redactDeep(result);
    if (!safe.count || safe.value.mode?.caveats?.some(line => line.startsWith("the judge's answer contained"))) return safe.value;
    return { ...safe.value, mode: { ...safe.value.mode!, caveats: [...(safe.value.mode?.caveats ?? []), redactionCaveat(safe.count)!] } };
}

/** A blind review says so on its result, whatever the outcome: no pull request context was read. */
function withoutPrMarked(result: ReviewerResult, options: ReviewerOptions): ReviewerResult {
    return options.blind ? { ...result, blind: true } : result;
}

async function review(cwd: string, base: string, config: Config, exec: Exec, progress: Progress, options: ReviewerOptions): Promise<ReviewerResult> {
    const settings = resolveReviewer(config, { ...options.choice, ...(options.full ? { mode: 'full' as const } : {}) });
    const trigger = options.trigger ?? (options.reviewsBefore ? 'backtest' : 'review');
    const git = async (args: string[]) => (await exec('git', args, { cwd, timeoutMs: GH_TIMEOUT_MS })).stdout.trim();
    const head = await git(['rev-parse', 'HEAD']);
    const baseSha = await git(['rev-parse', `${base}^{commit}`]);
    const branch = options.branch ?? await git(['rev-parse', '--abbrev-ref', 'HEAD']);
    const repoRoot = (await git(['rev-parse', '--show-toplevel'])) || cwd;
    // The caps with where the daily cost cap comes from, so a review skipped by it says what the cap is and how to change it.
    const caps = capOrigin(settings, repoRoot);
    let attempts: VerdictStore | undefined;
    // What was asked, from the first line: every verdict, a review that never ran included, says what was asked and what ran.
    let modeRecord: ModeRecord = askedOnly(settings);
    // A review that ends without a verdict says why where the person looks (status, Studio, MCP), not only in a log.
    // Judges whose runs no dollar cap could count (judge-cost.ts): said on every outcome, a failed or unavailable one too.
    const unpriced = new Map<ReviewerName, string | undefined>();
    const none = (outcome: 'unavailable' | 'skipped', reason: string, extra: Partial<ReviewerResult> = {}): ReviewerResult => {
        if (attempts && branch !== 'HEAD') attempts.recordAttempt(branch, { head, outcome, reason, at: new Date().toISOString() });
        const mode = { ...modeRecord, ...extra.mode, ran: 'none' as const };
        const uncounted = unpricedCaveat(unpriced);
        return { outcome, items: [], unverified: [], resolved: [], answerInReply: [], notes: [], advisory: [], disputed: [], dropped: [], dismissed: [], reason, reviewers: [], cached: false, ...extra, mode: uncounted ? { ...mode, caveats: [...(mode.caveats ?? []), uncounted] } : mode };
    };
    if (!head || !baseSha) return none('unavailable', `not a repository, or ${base} is unknown`);
    const store = await VerdictStore.open(cwd, exec);
    if (!store) return none('unavailable', 'no git directory to keep verdicts in');
    attempts = store;

    const candidates = settings.reviewers.filter(isReviewerName);
    const installed = new Map<ReviewerName, Installed>();
    // Under a profile, a judge that would read another organization's state on this machine is not run: unavailable, never a pass.
    const profile = appliedProfile();
    const isolation = new Map<ReviewerName, JudgeIsolation>();
    const skipped: string[] = [];
    // Each judge that was found but not run, with its own reason: the summary names it, never "not installed".
    const skippedBy = new Map<ReviewerName, string>();
    const skip = (name: ReviewerName, why: string) => {
        skipped.push(why);
        skippedBy.set(name, why);
    };
    for (const name of candidates) {
        if (name === 'api') {
            // The API judge is installed when the team configured it and the key it names is set. Offline and in CI, its url
            // and key_env must be the base's too, unless the config was already read at a trusted ref (config-at-base.ts).
            const api = settings.api;
            const refused = api && !options.trustedRef ? apiAddressRefusal(repoRoot, runCodeBase(repoRoot, head, baseSha), api, isCi(options.ci)) : undefined;
            if (refused) skip(name, `api: ${refused}`);
            else if (api && process.env[api.key_env]) installed.set('api', { binary: 'api', version: api.model });
            continue;
        }
        const found = await resolveAdapter(ADAPTERS[name], cwd, exec);
        if (!found) continue;
        const isolated = withJudgeHome(judgeIsolation(name, profile), options.judgeHomes?.[name]);
        if (isolated.skip) {
            skip(name, `${name} skipped under profile ${profile!.name}: ${isolated.skip}`);
            continue;
        }
        // RIGOUR_OFFLINE=1: a CLI that would call its vendor's public API is refused, said with the fix (reviewer-endpoint.ts).
        const offline = offlineReviewerRefusal(name, process.env, isolated.env);
        if (offline) {
            skip(name, offline);
            continue;
        }
        // A judge that cannot be kept from the reviewed repository's own config does not review (adapters.ts, codex-model.ts).
        const unsafe = judgeRefusal(name, found.version, !!options.independent || !!options.trustedRef || isCi(options.ci), isolated.env);
        if (unsafe) {
            skip(name, unsafe);
            continue;
        }
        installed.set(name, found);
        isolation.set(name, isolated);
    }
    const vendorOf = (name: ReviewerName) => (name === 'api' ? apiVendor(settings.api) : ADAPTERS[name].vendor);
    const authors = vendorsOf(await git(['log', '--format=%(trailers:key=Co-Authored-By,valueonly)%(trailers:key=Co-authored-by,valueonly)', `${baseSha}..HEAD`]));
    const mode: ReviewMode = settings.mode;
    // The team's model for a judge, when Rigour knows it.
    const teamModel = (name: ReviewerName) => settings.models[name] ?? (name === 'claude' ? settings.model : name === 'api' ? settings.api?.model : undefined);
    const select = (listed: ReviewerName[]) => selectReviewers(listed, mode, authors, new Set(installed.keys()), settings.judges, vendorOf);
    // The listed order, or the one the judges' record here puts them in (judge-record.ts).
    const runnable = candidates.filter(name => installed.has(name));
    const ranked = settings.judge_order === 'record' && runnable.length > 1 ? rankJudges(runnable, store.judgeEntries(), teamModel) : { order: runnable, moved: new Map<ReviewerName, string>() };
    let reviewers = select(ranked.order);
    // Said only where it changed who reviews, or who goes first.
    const passedOver = select(runnable).filter((name, i) => reviewers[i] !== name && ranked.moved.has(name));
    const orderNote = passedOver.length ? [`${reviewers.join(' and ')} ${reviewers.length > 1 ? 'review' : 'reviews'} first, not the order listed: ${passedOver.map(name => ranked.moved.get(name)).join('; ')} (review.reviewer.judge_order: record)`] : [];
    if (skipped.length) modeRecord = { ...modeRecord, skipped };
    if (reviewers.length === 0) {
        const why = skipped.length ? skipped.join('; ') : `no reviewer installed: ${candidates.map(n => ADAPTERS[n].binary).join(', ') || 'review.reviewer.reviewers is empty'}`;
        return none('unavailable', why);
    }
    modeRecord = { ...modeRan(settings, reviewers, candidates, installed, skippedBy), ...(skipped.length ? { skipped } : {}) };
    if (reviewers.length < 2 && mode === 'full' && (settings.required.panel || settings.required.mode)) {
        return none('unavailable', `rigour.yml requires two reviewers from different vendors, and ${modeRecord.degraded}`, { reviewers, mode: modeRecord });
    }
    // The orchestrator runs the specialists on the first judge. A team floor on the panel or the mode wins over it.
    const orchestrator = resolveSwitch('orchestrator', config, options.orchestrator);
    let orchestrate = orchestrator.enabled;
    if (orchestrator.refused.length) modeRecord = { ...modeRecord, refused: [...(modeRecord.refused ?? []), ...orchestrator.refused] };
    if (orchestrate && (settings.required.panel || settings.required.mode)) {
        orchestrate = false;
        modeRecord = { ...modeRecord, refused: [...(modeRecord.refused ?? []), 'orchestrator refused: rigour.yml requires the panel or the mode'] };
    }
    if (orchestrate) {
        // The orchestrator asks the first judge; with escalate: risk, a risky change may get the others too (routing.ts).
        if (settings.escalate !== 'risk') reviewers = reviewers.slice(0, 1);
        modeRecord = { ...modeRecord, asked: 'orchestrator', ran: 'orchestrator', source: orchestrator.source };
    }

    // RIGOUR_OFFLINE=1 without a GitHub Enterprise host: reviewed without pull request context, and said (utils/offline.ts).
    // Judged as `gh api`, which the reviews are read with: offline, only GH_HOST names its host (github-offline.ts).
    const githubRefused = options.blind ? undefined : ghOfflineRefusal(['api'], cwd);
    if (githubRefused) progress(`Rigour reviewer: no pull request context read (${githubRefused})`);
    const gh = options.blind || githubRefused ? undefined : ghFor(cwd, exec, await githubEnv(cwd, config.review?.github_account ?? process.env.RIGOUR_GITHUB_ACCOUNT, exec));
    const found = gh ? await findPullRequest(gh, branch, head, options.pr) : {};
    if (found.error) return none('unavailable', found.error, { reviewers });
    const pr = found.pr;
    if (trigger === 'push' && !options.full && !options.force) {
        const skip = skipReason(settings.on_push, branch, pr);
        if (skip) return none('skipped', skip, { reviewers, pr: pr?.number });
    }
    let reviews: HumanReviews = { markdown: 'none\n', key: '', count: 0, approvals: [], labels: [] };
    if (gh && pr) {
        const read = await humanReviews(gh, pr, options.reviewsBefore);
        if (read.error) return none('unavailable', read.error, { reviewers, pr: pr.number });
        reviews = read.reviews!;
    }
    const added = options.context ? readHostContext(repoRoot, options.context) : undefined;
    if (added && 'problem' in added) return none('unavailable', added.problem, { reviewers, ...(pr ? { pr: pr.number } : {}) });
    if (added) modeRecord = { ...modeRecord, context: hostContextRecord(added) };
    const hostKey = hostContextKey(added);
    const stateRoot = options.stateRoot ?? cwd;
    // Dismissals count only where the team allows them; otherwise the file, if any, is ignored.
    const dismissals = settings.dismissals ? readReviewDismissals(stateRoot) : [];
    // A backtest sees the description as it read at the review, never a later edit describing later code.
    const body = gh && pr && options.reviewsBefore
        ? (await bodyAsOf(gh, pr.number, options.reviewsBefore)) ?? '(the description as of this review could not be recovered: judge claims against the code and its comments only)\n'
        : pr?.body || '(no pull request description)\n';
    const rules = rulesText(cwd, options.trustedRef);
    // The team's review instructions, read where the reviewer reads its settings: the base for an independent review.
    const instructions = settings.instructions ? readInstructions(repoRoot, settings.instructions, options.trustedRef) : undefined;
    const teamBlock = instructions?.text ? instructionsBlock(instructions.path, instructions.text) : undefined;
    // run_code is read from the base's rigour.yml (run-code-base.ts): a branch cannot turn it on for itself.
    const runCode = runCodeAllowed(settings.run_code, { ci: isCi(options.ci), independent: !!options.independent || !!options.trustedRef, backtest: trigger === 'backtest' }, () => {
        const fromBase = baseRunCode(repoRoot, runCodeBase(repoRoot, head, baseSha, options.trustedRef), settings.run_code);
        return fromBase.refused ?? copySizeRefusal(repoRoot, head, fromBase.maxMb, orchestrate ? MAX_COPIES : 1);
    });
    // How the switches route this change (routing.ts); a team's floor on the reviewer keeps the cheap model out (tiering.ts).
    const routing: RouteSettings = {
        judges: reviewers, mode: settings.mode, full: !!options.full, orchestrate, escalate: settings.escalate, cheap: settings.tiers,
        modelOf: teamModel,
        // Every pass carries the team's instructions in full: they come out of what a pass's diff may take.
        limitOf: name => Math.max(1, passLimit(name, settings.timeout_ms) - (teamBlock?.length ?? 0)),
    };
    // The orchestrator gives each judge some of the steps by number, so it needs the prompt that has them.
    const shortPrompt = settings.prompt === 'short' && !orchestrate;
    if (shortPrompt) modeRecord = { ...modeRecord, prompt: 'short' };
    // In the fingerprint only when set: with these off, every key is what it was before they existed.
    const switchKeys = [...instructionsKey(instructions), ...(runCode.on ? ['run_code on'] : []), ...(settings.panel ? [PANEL_KEY] : []), ...(settings.second_look ? [SECOND_LOOK_KEY] : []), ...(settings.judge_order === 'record' ? ['judge_order record'] : []),
        ...(options.findEverything ? [FIND_EVERYTHING_KEY] : (config.review?.max_review_points ?? 5) !== 5 ? [`review points ${config.review!.max_review_points}`] : []), ...(shortPrompt ? [SHORT_PROMPT_KEY] : []),
        // A verdict from the cheap model, or from another plan, never answers once the switches that chose it change.
        ...(Object.keys(settings.tiers).length ? [`tiers ${JSON.stringify(settings.tiers)}`] : []), ...(routesTogether(routing) ? [ROUTES_KEY] : [])];
    // The goal the description declares, for step 12: only what a model must judge (goal/goal.ts proves the rest), only with the goal check on.
    const goalOn = resolveSwitch('goal', config, options.goal).enabled;
    const goalItems = goalOn ? modelGoalItems(parseGoal(body)) : [];
    const goalText = goalItems.map(item => `- [${item.kind}] ${item.text}`).join('\n');
    // The acceptance criteria a readiness verdict reads (readiness.ts), from the description this review read.
    const criteria = pr ? acceptanceCriteria(body) : undefined;
    // The description this verdict was built from, so a later run reusing it can tell it read the same one (reviewer/stored.ts).
    const bodySha256 = pr?.body ? descriptionHash(pr.body) : null;
    const previous = branch !== 'HEAD' ? store.branchState(branch) : undefined;
    // The same commit, asked again with the same settings and reviews (the background run, then the person): the verdict it already has.
    // A delta verdict never answers a full request; a full one answers either.
    const coverageOn = config.review?.coverage !== false;
    const everything = !!options.findEverything;
    const reviewPointsOn = everything || config.review?.review_points !== false;
    const maxReviewPoints = everything ? Infinity : config.review?.max_review_points;
    const inputsKey = sha([PROMPT_VERSION, rules, body, goalText, reviews.key, JSON.stringify([coverageOn, reviewPointsOn, settings.mode, settings.panel, settings.judges, settings.escalate, settings.panel_max_items, settings.cross_models, settings.models, candidates, orchestrate ? SPECIALISTS_KEY : '']), [...installed].map(([n, i]) => `${n} ${i.version}`).join(';'), ...switchKeys, ...hostKey]);
    // A review the caps cut short is not the answer, nor what a delta builds on, once they leave room for all of it.
    const cutShort = previous ? store.readJson<{ inputs?: { mode?: ModeRecord } }>(previous.verdict)?.inputs?.mode?.route?.needs : undefined;
    const owesWhole = !!cutShort && roomFor(cutShort, { spent: store.spend(), caps });
    if (!options.force && !owesWhole && previous?.head === head && previous.inputsKey === inputsKey && !(options.full && previous.mode === 'delta') && fs.existsSync(store.decidedPath(previous.verdict))) {
        const verdict = store.readJson<Verdict & { inputs?: { mode?: ModeRecord; reviewers?: ReviewerName[] } }>(previous.verdict);
        const decided = store.readJson<Decided>(store.decidedPath(previous.verdict));
        if (verdict && decided) {
            // The record written with that verdict; a verdict from before records has none.
            const recordPath = store.recordPath(previous.verdict);
            const record = store.readJson<ReviewRecord>(recordPath);
            return { ...result(redismiss(decided, dismissals), verdict, verdict.inputs?.reviewers ?? reviewers, previous.mode, 'same commit and inputs as the last verdict', true, reviews, pr, verdict.inputs?.mode ?? modeRecord, settings.dismissals), ...(record ? { record, recordPath } : {}) };
        }
    }
    // What the team already knows, for every judge; built once, and its risk count decides escalation.
    const fullDiff = (await exec('git', ['diff', `${baseSha}...HEAD`], { cwd, timeoutMs: GH_TIMEOUT_MS })).stdout;
    const previousIsAncestor = !!previous && previous.head !== head && fs.existsSync(previous.verdict) && (await exec('git', ['merge-base', '--is-ancestor', previous.head, 'HEAD'], { cwd, timeoutMs: GH_TIMEOUT_MS })).exitCode === 0;
    const sincePrevious = previousIsAncestor ? new Set((await git(['diff', '--name-only', `${previous!.head}..HEAD`])).split('\n').filter(Boolean)) : new Set<string>();
    const changedFiles = [...fullDiff.matchAll(/^diff --git a\/.* b\/(.*)$/gm)].map(m => m[1]);
    const context = buildContext({
        cwd, stateRoot, dismissals, diff: fullDiff, router: config.gates.deep?.router, lessons: config.gates.deep?.review_lessons, ...(pr ? { pr: pr.number } : {}), touched: sincePrevious, checks: options.checks ?? [], covered: options.covered ?? [],
        noDescription: !!options.blind || !pr,
        ...(options.trustedRef ? { trustedRef: options.trustedRef } : {}),
        // Only when the instructions are served: a file that could not be read keeps serving its rules as rules.
        ...(settings.instructions && instructions?.text ? { instructions: { file: settings.instructions, text: instructions.text } } : {}),
        previousPanel: previousIsAncestor ? store.readJson<Verdict>(previous!.verdict)?.panel?.items : undefined,
        docs: await relatedDocs(cwd, changedFiles, exec),
    });
    // Full or delta. It depends on who judges, since other judges review the whole change, so the route asks it of each choice.
    const versionsOf = (names: ReviewerName[]) => names.map(name => `${name} ${installed.get(name)!.version}`).join(';');
    // What changes the instructions themselves; the context pack changes with every commit, so it is in the fingerprint, not here.
    const rulesHashOf = (names: ReviewerName[]) => sha([versionsOf(names), PROMPT_VERSION, rules, body, reviews.key, ...switchKeys, ...hostKey]);
    const mergedBase = await mergesBaseIn(cwd, baseSha, exec);
    const linesSince = previousIsAncestor ? await linesChanged(cwd, previous!.head, 'HEAD', exec) : 0;
    const sinceDiff = previousIsAncestor ? (await exec('git', ['diff', `${previous!.head}..HEAD`], { cwd, timeoutMs: GH_TIMEOUT_MS })).stdout : '';
    const fullBecause = (names: ReviewerName[]): string | undefined => {
        if (options.full) return 'full review requested';
        if (!previous || !fs.existsSync(previous.verdict)) return `no earlier verdict on ${branch}`;
        if (previous.head !== head && !previousIsAncestor) return `last reviewed commit ${previous.head.slice(0, 9)} is not an ancestor (rebase or amend)`;
        if (mergedBase) return `HEAD merges ${base}`;
        if (previous.reviewsKey !== reviews.key) return 'a human review changed';
        if (previous.rulesHash !== rulesHashOf(names)) return added ? "prompt, rules, reviewers or the host's context changed" : 'prompt, rules or reviewers changed';
        if (owesWhole) return 'the caps cut the last review short';
        if (previous.chain >= MAX_DELTAS) return `${previous.chain} delta reviews since the last full one`;
        if (linesSince > MAX_DELTA_LINES) return `delta over ${MAX_DELTA_LINES} lines`;
        return previous.head === head ? 'same commit as the last verdict' : undefined;
    };
    const openBefore = previous ? store.readJson<OpenItem[]>(store.openPath(previous.verdict)) ?? [] : [];

    // What one judge would be given: the shared input files and the reviewable diff. Every mode's cost row measures this.
    const hunks = parseHunks(fullDiff);
    const size = reviewable(hunks);
    const shared = reviews.markdown.length + body.length + context.text.length + (options.hints?.trim() || 'none\n').length + (goalText?.length ?? 0) + (teamBlock?.length ?? 0) + (added?.facts?.text.length ?? 0);
    const projectedSingle = shared + size.chars;
    // The route, decided once, before any run: which parts, which model, how many judges and passes (routing.ts).
    const route = chooseRoute(routing, {
        hunks, humanReviews: reviews.count, rulesAndLessons: context.rules.length + context.lessons, goal: goalItems.length > 0, risky: context.risky,
        required: settings.required.mode || settings.required.panel || orchestrator.required, migration: changedFiles.some(isMigration),
        securityChecks: (options.checks ?? []).filter(c => /\bsecurity\b/i.test(c)).length, shared,
        since: names => (fullBecause(names) ? undefined : { hunks: parseHunks(sinceDiff), carried: openBefore.length }),
    }, { spent: store.spend(), caps, costs: store.costs(), baseline: orchestrate ? store.freezeBaseline(BASELINE_MIN_SINGLES) : store.baseline() });
    const { passes, limit, parts: selected, plan: planNote } = route;
    let tier = route.tier;
    reviewers = route.judges;
    if (route.escalation) modeRecord = { ...modeRecord, ...(!orchestrate && reviewers.length === 1 ? { ran: 'single' as const } : {}), escalation: route.escalation };
    if (tier) modeRecord = { ...modeRecord, tier };
    /** What happened to the route once it ran, for its line. */
    const routed = (after: string) => {
        if (modeRecord.route) modeRecord = { ...modeRecord, route: { ...modeRecord.route, after: [...(modeRecord.route.after ?? []), after] } };
    };
    const reviewerVersions = versionsOf(reviewers);
    const rulesHash = rulesHashOf(reviewers);
    const whyFull = fullBecause(reviewers);
    const scope: 'full' | 'delta' = whyFull ? 'full' : 'delta';
    // A delta on a review the caps cut short takes its place, so what that one still owes goes with it.
    if (route.record) modeRecord = { ...modeRecord, route: { ...route.record, ...(scope === 'delta' && cutShort && !route.record.needs ? { needs: cutShort } : {}) } };
    let why = whyFull ?? `since ${previous!.head.slice(0, 9)}`;
    // What the review says about the instructions and run_code, and which judges run code (those whose sandbox was verified).
    const caveats = [...orderNote, ...instructionsCaveats(instructions), ...hostContextCaveats(added), ...(githubRefused ? [`no pull request, description or human review was read: ${githubRefused}`] : []), ...(runCode.refused ? [runCode.refused] : []), ...(settings.prompt === 'short' && orchestrate ? ['the orchestrator divides the steps, so the judges were given those and not the short prompt (review.reviewer.prompt)'] : []), ...(runCode.on ? [...reviewers.map(name => judgeRunCodeRefusal(name, installed.get(name)?.version, isolation.get(name)?.env)).filter((line): line is string => !!line), ...copyCaveats(repoRoot, head)] : [])];
    if (instructions) modeRecord = { ...modeRecord, instructions: { path: instructions.path, from: instructions.from, ...(instructions.hash ? { hash: instructions.hash } : {}), served: !!teamBlock } };
    if (caveats.length) modeRecord = { ...modeRecord, caveats };
    const ranCode = new Set<ReviewerName>();
    const runsCode = (name: ReviewerName) => runCode.on && !judgeRunCodeRefusal(name, installed.get(name)?.version, isolation.get(name)?.env);

    const previousVerdictText = scope === 'delta' ? fs.readFileSync(previous!.verdict, 'utf8') : '';
    const fingerprint = sha([head, baseSha, scope, modeRecord.ran, context.key, inputsKey, reviewerVersions, previousVerdictText, ...route.keys.taken]);
    const verdictFile = store.verdictPath(head, fingerprint);
    const openFile = store.openPath(verdictFile);
    const previousOpen = scope === 'delta' ? openBefore : undefined;

    // Quotes checked as the judge gave them; a confirmed quote that holds a secret is kept, redacted, with the verdict.
    const confirming = confirmingVerifier(checkoutVerifier(cwd));
    const verify = confirming.verify;
    const reuseVerify = (stored: Verdict) => storedVerifier(checkoutVerifier(cwd), stored.redacted_quotes);
    const prior: PriorChecks = { approvals: reviews.approvals, inCheckout: checkoutSearch(cwd), changed: changedLinesOf(fullDiff), labels: reviews.labels, ...(maxReviewPoints !== undefined ? { maxReviewPoints } : {}) };
    // Cheap-model-first (reviewer/tiering.ts): for one judge, until its answer is not a verdict.
    const cheapModel = () => (tier?.tier === 'cheap' && !tier.escalated ? tier.model : undefined);
    const modelFor = (name: ReviewerName) => (name === reviewers[0] ? cheapModel() : undefined) ?? settings.models[name] ?? (name === 'claude' ? settings.model : undefined);
    // The record of the review, written beside the verdict once and rebuilt from the same verdict on a cached read.
    // What a judge reads besides the repository and Rigour's inputs, on this machine: on the record, so "the same judge" is a claim it can check.
    const outsideOf = (reviewer: string) => {
        const outside = ADAPTERS[reviewer as ReviewerName]?.outsideRepo?.(os.homedir(), installed.get(reviewer as ReviewerName)?.version, isolation.get(reviewer as ReviewerName)?.env);
        return { ...(outside ? { outside_repo: outside } : {}), ...(ranCode.has(reviewer.split(/[: ]/)[0] as ReviewerName) ? { ran_code: true as const } : {}) };
    };
    // The model that ran: a codex judge that ran code runs without its config.toml, so the person's own model is named.
    const judgeModel = (name: ReviewerName) => modelFor(name) ?? (ranCode.has(name) ? runCodeModel({ name, model: undefined, env: isolation.get(name)?.env }) : undefined);
    const withRecord = (accounted: Decided, verdict: Verdict, cached: boolean): ReviewerResult => {
        const res = { ...result(accounted, verdict, reviewers, scope, why, cached, reviews, pr, modeRecord, settings.dismissals), ...(everything ? { everything } : {}) };
        const judges = (verdict.reviewers ?? []).map(r => ({ reviewer: r.reviewer, ...(installed.get(r.reviewer as ReviewerName)?.version ? { version: installed.get(r.reviewer as ReviewerName)!.version } : {}), ...(judgeModel(r.reviewer as ReviewerName) ? { model: judgeModel(r.reviewer as ReviewerName) } : {}), ...(typeof r.cost_usd === 'number' ? { cost_usd: r.cost_usd } : {}), ...(r.trace?.turns ? { turns: r.trace.turns } : {}), ...outsideOf(r.reviewer) }));
        const recordPath = store.recordPath(verdictFile);
        const record = (cached && store.readJson<ReviewRecord>(recordPath)) || buildRecord({ head, base: baseSha, scope, verdict, accounted, judges, lessonsServed: context.lessons, humanReviews: reviews.count, blind: options.blind, instructions: modeRecord.instructions, caveats: modeRecord.caveats, ...(modeRecord.route ? { route: routeLine(modeRecord.route) } : {}) });
        if (!cached || !fs.existsSync(recordPath)) store.writeJson(recordPath, record);
        const applied = lessonsApplied(verdict.lessons ?? [], context.servedLessons);
        const goal = goalOn ? { goal: goalAnswers(verdict.goal ?? [], reuseVerify(verdict)) } : {};
        return { ...res, record, recordPath, ...(applied.length ? { lessonsApplied: applied } : {}), ...(verdict.coverage ? { coverage: verdict.coverage } : {}), ...(criteria ? { criteria } : {}), ...goal, lessonAnswers: lessonAnswers(verdict.lessons ?? []) };
    };
    if (!options.force && fs.existsSync(verdictFile) && fs.existsSync(openFile)) {
        const verdict = store.readJson<Verdict>(verdictFile)!;
        return withRecord(decide(verdict, previousOpen, reuseVerify(verdict), prior, dismissals), verdict, true);
    }

    // The same content, reviewed on another commit (a rebase, an amend, a cherry-pick, another branch): its verdict, once the
    // base under every file it cites is checked unchanged. Only a full review: a delta depends on the verdict before it.
    const contentKeyOf = (names: ReviewerName[], keys: string[]) => sha([inputsKey, modeRecord.ran, versionsOf(names), context.key, reviewableBlobs(fullDiff), ...keys]);
    const contentKey = scope === 'full' ? contentKeyOf(reviewers, route.keys.taken) : undefined;
    // Where the caps cut this route short, a review that took all of it answers first; one cut short never answers for all of it.
    const reused = contentKey && !options.force ? store.contentEntry(contentKeyOf(route.whole, route.keys.whole)) ?? store.contentEntry(contentKey) : undefined;
    if (reused && sameBlobs(reused.cited, await baseBlobs(git, baseSha, Object.keys(reused.cited)))) {
        const verdict = store.readJson<Verdict & { inputs?: { mode?: ModeRecord; reviewers?: ReviewerName[] } }>(reused.verdict);
        if (verdict) {
            // The route that verdict took, and who judged it: the caps may not leave room for either now.
            if (verdict.inputs?.mode?.route) modeRecord = { ...modeRecord, route: verdict.inputs.mode.route };
            if (route.record?.needs && verdict.inputs?.reviewers) reviewers = verdict.inputs.reviewers;
            why = `same content as the verdict on ${reused.head.slice(0, 9)}`;
            const accounted = decide(verdict, undefined, reuseVerify(verdict), prior, dismissals);
            store.writeJson(verdictFile, { ...verdict, inputs: { head, base: baseSha, scope, why, mode: modeRecord, reviewers, versions: reviewerVersions, authors: [...authors], fingerprint, human_reviews: reviews.count, reviews_before: options.reviewsBefore ?? null, since: null, at: new Date().toISOString(), cache: 'content', from: reused.head, body_sha256: bodySha256 } });
            store.writeJson(openFile, accounted.open);
            store.writeJson(store.decidedPath(verdictFile), accounted);
            // A reused verdict ran nothing: it credits the savings ledger with what one judge would have been given.
            if (modeRecord.asked === 'orchestrator' || (modeRecord.asked === 'single' && modeRecord.ran === 'single')) {
                store.recordCost({ at: new Date().toISOString(), mode: modeRecord.asked === 'orchestrator' ? 'orchestrator' : 'single', lines: size.lines, projectedSingleChars: projectedSingle * route.judges.length, ...(modeRecord.asked === 'orchestrator' ? { projectedChars: 0 } : {}), actualChars: 0, actualUsd: 0, runs: 0, cache: 'content' });
            }
            if (branch !== 'HEAD') store.recordBranch(branch, { head, verdict: verdictFile, mode: scope, rulesHash, reviewsKey: reviews.key, inputsKey });
            return { ...withRecord(accounted, verdict, true), cache: 'content' as const };
        }
    }
    const over = orchestrate && passes.length === 0 ? undefined : overBudget(store.spend(), caps, orchestrate ? passes.length * reviewers.length : reviewers.length);
    // A team that requires the reviewer, or the orchestrator, gets no quieter review when the caps are reached: unavailable.
    if (over) return none(settings.required.panel || settings.required.mode || orchestrator.required ? 'unavailable' : 'skipped', over, { reviewers, scope, why, pr: pr?.number });

    // Removed in the finally below; on a SIGINT, SIGTERM or SIGHUP too, and by the next run_code review's sweep after a kill -9.
    const work = reviewWorkDir();
    const unregisterWork = onTermination(() => fs.rmSync(work, { recursive: true, force: true }));
    // Every run this review makes, failed ones included: the caps count each, and the review's cost row sums them.
    const tally = { runs: 0, chars: 0, usd: 0 };
    const spent = (usd: number | undefined, chars: number) => {
        store.addSpend(1, usd);
        tally.runs++;
        tally.chars += chars;
        tally.usd += usd ?? 0;
    };
    const spentUsd = () => Math.round(tally.usd * 10_000) / 10_000;
    // A run's answer with its cost (judge-cost.ts): Codex's tokens priced at its model; what stays unpriced is said on the record.
    // `ran`: the model the run used when it is not the judge's own (a cross-examination's review.reviewer.cross_models).
    const answerOf = (name: ReviewerName, stdout: string, ran: string | undefined = modelFor(name)) => {
        const model = name === 'api' ? settings.api?.model : runCodeModel({ name, model: ran, env: isolation.get(name)?.env });
        const answer = pricedAnswer(ADAPTERS[name].answer(stdout), model);
        if (answer.costUsd === undefined) unpriced.set(name, model);
        return answer;
    };
    // One row per fresh review, for the savings ledger: one judge asked for and run, or orchestrated with everything it ran.
    const recordReviewCost = () => {
        const orchestrated = modeRecord.asked === 'orchestrator';
        // A tiered review by the one judge escalate: risk left is a row too: what tiering spends is what turns it off.
        const single = modeRecord.ran === 'single' && (modeRecord.asked === 'single' || (!!tier && !!route.escalation));
        if (!orchestrated && !single) return;
        // Each judge the route asked would have been given the whole change. The tier answers for one judge's one pass: what
        // a second judge or a split adds is not the cheap model's cost.
        const { length: judges } = route.judges;
        store.recordCost({
            at: new Date().toISOString(), mode: orchestrated ? 'orchestrator' : 'single', lines: size.lines, projectedSingleChars: projectedSingle * judges,
            ...(orchestrated ? { projectedChars: judges * passes.reduce((sum, pass) => sum + shared + pass.diff.length, 0) } : {}),
            actualChars: tally.chars, actualUsd: spentUsd(), runs: tally.runs, ...(tier && passes.length <= 1 ? { tier: tier.tier } : {}),
        });
    };
    // One judge run, by CLI or by API: the same prompt, the same cost accounting, the same trace.
    let inlineInputs: Array<{ path: string; text: string }> = [];
    // The raw answer: its quotes are checked against the checkout as the judge gave them; what is stored is redacted (redact.ts).
    // What a run may spend: what the review's cost cap (review.reviewer.max_usd_per_review) and today's
    // (max_usd_per_day) leave once what the finished runs spent and the budgets of runs still going are taken off,
    // whichever is less, shared by `together` runs started at once.
    let inFlightUsd = 0;
    let inFlightRuns = 0;
    const reviewLeft = () => (caps.max_usd_per_review === undefined ? undefined : caps.max_usd_per_review - tally.usd);
    const dayLeft = () => (caps.max_usd_per_day === undefined ? undefined : caps.max_usd_per_day - store.spend().usd);
    const shareOfCap = (together = 1) => {
        const left = [reviewLeft(), dayLeft()].filter((usd): usd is number => usd !== undefined).map(usd => usd - inFlightUsd);
        return left.length ? reviewBudget(Math.min(...left), 0, together) : undefined;
    };
    // A run the cap stopped (stoppedAtCap): the review asks no other run, and says the cap is why.
    let capStop: string | undefined;
    /**
     * Why the caps leave no room for one more run (a retry, a spare judge, a follow-up), or nothing when they do: the
     * per-review and the daily caps, with the runs still going counted as runs and at what they may spend.
     */
    const noRoomForOneMore = () => {
        const today = store.spend();
        return capStop ?? overBudget({ runs: today.runs + inFlightRuns, usd: today.usd + inFlightUsd }, caps, 1, tally.usd + inFlightUsd);
    };
    // The host's tools, once the review is sure to ask a judge. The variables that hold its servers' keys never reach one.
    let hostTools: HostTools | undefined;
    const toolsUrl = (name: ReviewerName) => (hostTools && TAKES_HOST_TOOLS.has(name) ? { hostToolsUrl: hostTools.url } : {});
    const unsetFor = (name: ReviewerName) => [...judgeUnset(name, settings.judge_env), ...(added?.tools?.variables ?? [])];
    // The judges whose plan is out of room, as earlier runs here and this review's own report it, and those that refused a run now.
    const limited = limitedJudges(store.judgeEntries());
    const refusedRun = new Map<ReviewerName, string>();
    const noteLimit = (name: ReviewerName, run: { stdout: string; exitCode: number }) => {
        const limit = usageLimit(name, run.stdout);
        if (limit?.reached) refusedRun.set(name, `its plan's usage limit is reached until ${untilText(limit.until)}`);
        if (limit ? limited.get(name) === limit.until : !limited.has(name) || run.exitCode !== 0) return;
        store.recordJudges([{ at: new Date().toISOString(), judge: name, until: limit?.until ?? null }]);
        if (limit) limited.set(name, limit.until);
        else limited.delete(name);
    };
    const runJudge = async (name: ReviewerName, prompt: string, model: string | undefined, budget = shareOfCap()) => {
        const capped = budget !== undefined ? { budgetUsd: budget } : {};
        inFlightUsd += budget ?? 0;
        inFlightRuns++;
        try {
            const run = await (name === 'api'
                ? runApiJudge(prompt, { url: settings.api!.url, model: settings.api!.model, key: process.env[settings.api!.key_env] ?? '', maxTurns: settings.api!.max_turns, timeoutMs: settings.timeout_ms, cwd, roots: [cwd, work, ...(added?.related ?? []).map(r => r.dir)], inputs: inlineInputs, ...(hostTools ? { hostTools } : {}), cache: apiVendor(settings.api) === 'anthropic', ...(settings.reasoning[name] ? { reasoning: settings.reasoning[name] } : {}), ...(options.fetch ? { fetchImpl: options.fetch } : {}), ...(budget !== undefined ? { maxUsd: budget } : {}) })
                : runsCode(name) ? codeRun(name, prompt, model, budget)
                    // A read-only judge's own isolation (#366: codex's model settings passed back as overrides) and its budget (#369).
                    : exec(installed.get(name)!.binary, ADAPTERS[name].args(prompt, model, { reasoning: settings.reasoning[name], version: installed.get(name)!.version, ...readOnlyConfig(name, isolation.get(name)?.env), ...toolsUrl(name), ...capped }), { cwd, timeoutMs: settings.timeout_ms, unset: unsetFor(name), ...judgeEnv(name, isolation.get(name), hostTools) }));
            noteLimit(name, run);
            return run;
        } finally {
            inFlightUsd -= budget ?? 0;
            inFlightRuns--;
        }
    };
    /**
     * Why a run stopped at a cost cap gave no verdict: undefined for any other run. A run is given its share of what the
     * caps leave; one that stops there gives no verdict, is not asked again, and is said to have stopped at its share,
     * like any judge that gave none. Only when what was spent has reached a cap is that cap the reason, recorded so
     * nothing else is asked.
     */
    const stoppedByCap = (name: ReviewerName, answer: Spend, budget: number | undefined): { error: string } | undefined => {
        if (!answer.stoppedAtCap) return undefined;
        const review = reviewLeft();
        const day = dayLeft();
        if (review !== undefined && review < MIN_RUN_USD) {
            capStop = `${name} stopped at this review's cost cap: $${spentUsd().toFixed(2)} spent of $${caps.max_usd_per_review!.toFixed(2)} (review.reviewer.max_usd_per_review); no verdict, and nothing else asked`;
        } else if (day !== undefined && day < MIN_RUN_USD) {
            capStop = `${name} stopped at today's cost cap: $${store.spend().usd.toFixed(2)} spent today of $${caps.max_usd_per_day!.toFixed(2)} (review.reviewer.max_usd_per_day); no verdict, and nothing else asked`;
        }
        if (capStop) return { error: capStop };
        return { error: `${name}: no verdict: stopped at its share of the cost cap ($${(answer.costUsd ?? 0).toFixed(2)} spent of its $${(budget ?? 0).toFixed(2)} share)` };
    };
    // A share too small to start a run with: the caps are reached for runs started together.
    const tooSmall = (share: number | undefined) => share !== undefined && share < MIN_RUN_USD;
    const capsLeftNote = () => [
        ...(caps.max_usd_per_review !== undefined ? [`$${spentUsd().toFixed(2)} spent of this review's $${caps.max_usd_per_review.toFixed(2)}, review.reviewer.max_usd_per_review`] : []),
        ...(caps.max_usd_per_day !== undefined ? [`$${store.spend().usd.toFixed(2)} spent today of $${caps.max_usd_per_day.toFixed(2)}, review.reviewer.max_usd_per_day`] : []),
    ].join('; ');
    // run_code: each run in a copy of the review's pool (at most two, reset between passes), removed when the review ends.
    let pool: CopyPool | undefined;
    const codeRun = (name: ReviewerName, prompt: string, model: string | undefined, budgetUsd: number | undefined) => {
        ranCode.add(name);
        modeRecord = { ...modeRecord, ranCode: [...ranCode] };
        return runInCopy(pool ??= copyPool(repoRoot, head, exec, progress), repoRoot, exec, { binary: installed.get(name)!.binary, name, version: installed.get(name)!.version, prompt, model, reasoning: settings.reasoning[name], timeoutMs: settings.timeout_ms, work, related: (added?.related ?? []).map(r => r.dir), unset: unsetFor(name), ...judgeEnv(name, isolation.get(name), hostTools), ...toolsUrl(name), ...(budgetUsd !== undefined ? { budgetUsd } : {}) });
    };
    // A failed run's own output can say why (a refused API key): the reason carries it.
    const hinted = <T extends object>(name: ReviewerName, run: { stdout: string; stderr: string }, answer: T | { error: string }) => withFailureHint(answer, name === 'api' ? undefined : judgeFailureHint(name, run, runsCode(name) ? runCodeUnset(name, judgeUnset(name, settings.judge_env)) : judgeUnset(name, settings.judge_env)));
    // What a killed run_code review left behind (its copies, what the CLIs kept under them) goes before this one starts.
    if (reviewers.some(runsCode)) {
        sweepStaleCopies();
        for (const left of sweepCliLeftovers(copyPrefix(), [codexHomeOf(undefined), codexHomeOf(isolation.get('codex')?.env)])) progress(`Rigour reviewer: ${left}`);
    }
    try {
        const file = (name: string, text: string) => {
            const target = path.join(work, name);
            fs.writeFileSync(target, text);
            return target;
        };
        const reviewsFile = file('previous-reviews.md', reviews.markdown);
        const prBodyFile = file('pr-description.md', body);
        const diffstatFile = file('diffstat.txt', await git(['diff', '--stat', `${baseSha}...HEAD`]));
        const diffFile = file('full.diff', fullDiff);
        const contextFile = file('team-knowledge.md', context.text);
        const hintsFile = file('hints.txt', options.hints?.trim() || 'none\n');
        const goalFile = goalText ? file('declared-goal.md', `${goalText}\n`) : undefined;
        const factsFile = added?.facts ? file('facts.md', added.facts.text) : undefined;
        const hostBlock = added && (factsFile || added.related.length || added.tools) ? hostContextBlock(added, factsFile) : undefined;
        // The host's context goes to every judge, whatever it is asked: the review, a cross-examination, a second look.
        const withHost = (text: string) => (hostBlock ? beforeAnswerFormat(text, hostBlock) : text);
        inlineInputs = [[reviewsFile, reviews.markdown], [prBodyFile, body], [diffstatFile, await git(['diff', '--stat', `${baseSha}...HEAD`])], [diffFile, fullDiff], [contextFile, context.text], [hintsFile, options.hints?.trim() || 'none\n'], ...(goalFile ? [[goalFile, `${goalText}\n`]] : []), ...(factsFile ? [[factsFile, added!.facts!.text]] : [])].map(([p, text]) => ({ path: p, text }));
        let delta = '';
        let deltaDiff: string | undefined;
        // A reviewer must report on the human reviews, unless every point was settled by the previous verdict and is carried.
        let needsPriorPoints = reviews.count > 0;
        if (scope === 'delta') {
            const previousOpenFile = file('previous-open.json', JSON.stringify(previousOpen, null, 2));
            const commitsFile = file('delta-commits.txt', await git(['log', '--format=%h %s', `${previous!.head}..HEAD`]));
            deltaDiff = sinceDiff;
            const deltaDiffFile = file('delta.diff', deltaDiff);
            // Human points the previous verdict resolved, whose files the new commits leave alone, are not judged again.
            const settled = (store.readJson<Verdict>(previous!.verdict)?.prior_points ?? []).filter(p => p.resolved && !evidenceTouched(p.evidence, sincePrevious));
            const settledFile = file('previous-resolved.json', JSON.stringify(settled, null, 2));
            delta = deltaBlock(previous!.head, previous!.verdict, previousOpenFile, commitsFile, deltaDiffFile, settledFile);
            if (settled.length) needsPriorPoints = false;
        }
        let merge = '';
        if (mergedBase) {
            const impact = await mergeImpact(cwd, await git(['merge-base', 'HEAD^1', 'HEAD^2']), 'HEAD^2', 'HEAD', exec);
            merge = mergeBlock(base, impact ? file('merge-impact.md', impact) : undefined);
        }
        // Coverage: the reviewer accounts for every changed unit (the reviewed range: the delta in delta mode). The
        // orchestrator splits the change across passes, so it is reviewed without it.
        const offered = coverageOn && !orchestrate ? changedUnits(cwd, deltaDiff ?? fullDiff) : undefined;
        const units: ChangedUnit[] = offered?.units ?? [];
        prior.units = units;
        const unitsFile = units.length ? file('changed-units.txt', unitsText(units, offered!.total - units.length)) : undefined;
        if (unitsFile) inlineInputs.push({ path: unitsFile, text: unitsText(units, offered!.total - units.length) });
        // The steps this change is asked for: the prompt and the orchestrator's focus block read the same ones.
        const asked = { dataAccess: touchesData(deltaDiff ? parseHunks(deltaDiff) : hunks), ...(goalFile ? { goalBlock: goalStep(goalFile) } : {}) };
        const rendered = renderPrompt({ repoRoot, branch, head: head.slice(0, 9), base, baseSha, mode: scope, reviewsFile, humanCount: reviews.count, prBodyFile, diffstatFile, diffFile, hintsFile, contextFile, deltaBlock: delta, mergeBlock: merge, ...asked, ...(unitsFile ? { coverageBlock: coverageStep(unitsFile) } : {}), reviewPoints: reviewPointsOn, ...(Number.isFinite(maxReviewPoints) ? { maxReviewPoints } : {}), findEverything: everything, short: shortPrompt, ...(options.trustedRef ? { rulesAtBase: true } : {}) });
        const prompt = withHost(teamBlock ? beforeAnswerFormat(rendered, teamBlock) : rendered);
        progress(`Rigour reviewer: reviewing ${head.slice(0, 9)} against ${base} (${scope}: ${why}; ${reviews.count} human review(s), written by ${[...authors].join(', ') || 'a person'}) with ${reviewers.join(', ')}`);
        if (route.record) progress(`Rigour reviewer: route: ${route.record.line}`);
        if (added?.tools && !(orchestrate && passes.length === 0)) {
            // In an empty folder: a server's command must not pick up a program or a setting from the change under review.
            const empty = path.join(work, 'mcp');
            fs.mkdirSync(empty);
            const served = await serveHostTools(added.tools, empty);
            if ('problem' in served) return none('unavailable', served.problem, { reviewers, scope, why, pr: pr?.number });
            hostTools = served;
            const without = reviewers.filter(name => !TAKES_HOST_TOOLS.has(name));
            const notes = [
                ...(served.unmarked.length ? [`allowed, but their server does not say they only read: ${served.unmarked.join(', ')}`] : []),
                ...(without.length ? [`${without.join(', ')} cannot be given the host's MCP tools, and judged without them`] : []),
            ];
            if (notes.length) modeRecord = { ...modeRecord, caveats: [...(modeRecord.caveats ?? []), ...notes] };
        }
        const started = Date.now();
        const ticker = setInterval(() => progress(`Rigour reviewer: still working (${Math.round((Date.now() - started) / 60_000)} min)`), PROGRESS_EVERY_MS);
        let parts: Verdict[] | undefined;
        // The same verdicts by judge, one or more each: what a panel compares.
        let byJudge: Array<{ judge: ReviewerName; parts: Verdict[] }> = [];
        try {
            // The single-judge fallback runs once: no retry, no spare judge.
            let once = false;
            if (orchestrate && passes.length === 0) {
                // Nothing for a model to review (only lockfiles, generated files): no run, and that is the verdict.
                parts = [];
                modeRecord = { ...modeRecord, specialists: { selected: [], returned: [], missing: [], passes: [], limit, none: 'nothing for the model reviewer to review' } };
            } else if (orchestrate) {
                const ran: NonNullable<ModeRecord['specialists']>['passes'] = [];
                const several = reviewers.length > 1;
                const planned = passes.length * reviewers.length;
                let everyPass = true;
                const passShare = shareOfCap(planned); // the passes run at once: each its share, decided before any starts
                if (tooSmall(passShare)) {
                    recordReviewCost();
                    return none('unavailable', `the cost caps leave less than $${MIN_RUN_USD.toFixed(2)} for each of ${planned} passes (${capsLeftNote()})`, { reviewers, scope, why, pr: pr?.number, spentUsd: spentUsd(), mode: modeRecord });
                }
                const failures = new Map<ReviewerName, string>();
                const slices = passes.map((pass, i) => ({ ...pass, file: file(`part-${i + 1}.diff`, pass.diff) }));
                // A pass stopped at its share is not asked again: it is a part not reviewed, like one that gave no answer.
                const askPass = async (judge: ReviewerName, pass: Pass & { file: string }) => {
                    const assigned = pass.specialists.map(id => SPECIALISTS.find(s => s.id === id)!);
                    const passPrompt = `${prompt}${focusBlock(assigned, pass.file, reviewSteps(asked), !!teamBlock)}`;
                    everyPass &&= !teamBlock || passPrompt.includes(teamBlock);
                    const result = await runJudge(judge, passPrompt, modelFor(judge), passShare);
                    const answer = answerOf(judge, result.stdout);
                    spent(answer.costUsd, shared + pass.diff.length); // every pass counts against the caps and the ledger, an answer or not
                    progress(`Rigour reviewer: ${judge} (${pass.specialists.join(', ')}) finished in ${Math.round((Date.now() - started) / 1000)}s (exit ${result.exitCode})`);
                    const empty = emptyAnswer(judge, answer);
                    const verdict = stoppedByCap(judge, answer, passShare) ?? (empty ? { error: `${judge} (${pass.specialists.join(', ')}): ${empty}` } : hinted(judge, result, result.exitCode === 0 || answer.text.trim()
                        ? parseVerdict(answer.text, needsPriorPoints && pass.specialists.includes('prior-points'), judge, answer)
                        : { error: `${judge} (${pass.specialists.join(', ')}): no answer (exit ${result.exitCode})${insideAgentNote()}` }));
                    if ('error' in verdict) failures.set(judge, verdict.error);
                    // Whether slicing held: a pass that read the full diff, or read, searched or printed a changed file outside its slice.
                    const sliceFiles = new Set(pass.sliced.map(i => route.hunks[i].file));
                    const outside = changedFiles.filter(f => !sliceFiles.has(f));
                    const trace = 'verdict' in verdict ? verdict.verdict.trace : undefined;
                    const beyond = trace ? trace.calls.some(c => {
                        const target = c.target.replace(/\\/g, '/');
                        return target.endsWith('/full.diff') || outside.some(f => names(target, f));
                    }) : null;
                    ran.push({ specialists: pass.specialists, hunks: pass.hunks.length, chars: pass.diff.length, readBeyondSlice: beyond, ...(several ? { judge } : {}) });
                    return verdict;
                };
                const runs = await Promise.all(reviewers.map(async judge => ({ judge, run: await runPasses(judge, slices, pass => askPass(judge, pass)) })));
                const { standing, returned, missing, back, lost, gaps } = judgesTogether(runs, failures);
                const specialists = { selected, returned, missing, passes: ran, limit, ...(planNote ? { plan: planNote } : {}), ...(teamBlock ? { instructionsEveryPass: everyPass } : {}) };
                if (orchestrator.required && (missing.length || !standing.length)) {
                    // A required orchestrator reviews every part or gives no verdict: a partial review, or one judge instead, is a quieter one.
                    recordReviewCost();
                    return none('unavailable', `${back}, and rigour.yml requires the orchestrator: every part or no verdict (not reviewed: ${missing.join('; ')})`, { reviewers, scope, why, pr: pr?.number, spentUsd: spentUsd(), mode: { ...modeRecord, specialists: { ...specialists, fallback: back } } });
                }
                if (standing.length) {
                    parts = standing.flatMap(({ run }) => run.parts);
                    byJudge = standing.map(({ judge, run }) => ({ judge, parts: run.parts }));
                    modeRecord = { ...modeRecord, specialists, ...(gaps.length ? { degraded: [modeRecord.degraded, ...gaps].filter(Boolean).join('; ') } : {}) };
                    if (missing.length) routed(`not reviewed: ${missing.join('; ')}`);
                    if (lost.length) routed(`no verdict from ${lost.join(' and ')}`);
                    reviewers = standing.map(({ judge }) => judge);
                } else {
                    // Fewer than half of the passes came back: one judge instead, once, only if the caps still allow a run; it counts too.
                    const short = noRoomForOneMore();
                    if (short) {
                        recordReviewCost();
                        return none('unavailable', `${back}, and the caps leave no run for one judge: ${short}`, { reviewers, scope, why, pr: pr?.number, spentUsd: spentUsd(), mode: { ...modeRecord, specialists: { ...specialists, fallback: back } } });
                    }
                    progress(`Rigour reviewer: ${back}; one judge reviews instead`);
                    modeRecord = { ...modeRecord, ran: 'single', specialists: { ...specialists, fallback: back } };
                    // No verdict from the cheap model is its one escalation, here as for one judge's answer.
                    if (cheapModel()) {
                        tier = { ...tier!, escalated: 'no valid verdict from the cheap model: one judge on the team\'s model' };
                        modeRecord = { ...modeRecord, tier };
                    }
                    routed(`one judge for the whole change${tier?.escalated ? " on the team's model" : ''} (${back})`);
                    reviewers = reviewers.slice(0, 1);
                    once = true;
                }
            }
            if (!parts) {
                // The judges run at once: each its share of the cap, decided before any starts; a retry gets what is left then.
                const judgeShare = shareOfCap(reviewers.length);
                if (tooSmall(judgeShare)) {
                    if (once) recordReviewCost();
                    return none('unavailable', `the cost caps leave less than $${MIN_RUN_USD.toFixed(2)} for each of ${reviewers.length} judges (${capsLeftNote()})`, { reviewers, scope, why, pr: pr?.number, spentUsd: spentUsd() });
                }
                const answers = await Promise.all(reviewers.map(async name => {
                    const ask = async (budget = shareOfCap()) => {
                        const run = await runJudge(name, prompt, modelFor(name), budget);
                        progress(`Rigour reviewer: ${name} finished in ${Math.round((Date.now() - started) / 1000)}s (exit ${run.exitCode})`);
                        const answer = answerOf(name, run.stdout);
                        spent(answer.costUsd, projectedSingle); // every run counts against the caps, an answer or not
                        // An answer of 0 output tokens is nothing at all (a login the CLI could not use), whatever its exit code says.
                        const empty = emptyAnswer(name, answer);
                        const stopped = stoppedByCap(name, answer, budget);
                        return { run, answer, stopped: !!stopped, verdict: stopped ?? (empty ? { error: `${name}: ${empty}` } : run.exitCode === 0 || answer.text.trim() ? hinted(name, run, parseVerdict(answer.text, needsPriorPoints, name, answer)) : undefined) };
                    };
                    let current = await ask(judgeShare);
                    // A run a cost cap stopped, at the review's cap or at its own share, is not a slip: it is not asked again,
                    // and gives no verdict, like a judge that answered nothing.
                    if (current.stopped) return current.verdict!;
                    // No verdict, whether a malformed answer or a run that died, is a slip, not a decision: asked once more, inside
                    // the per-review and the daily caps, with what the runs still going may spend counted.
                    const slipped = !current.verdict || 'error' in current.verdict;
                    // A plan at its limit refuses the second run too: the next judge gets the change instead.
                    if (slipped && refusedRun.has(name)) return { error: `${name}: ${refusedRun.get(name)}` };
                    const noRetry = !once && slipped ? noRoomForOneMore() : undefined;
                    if (noRetry) return hinted(name, current.run, { error: `${name}: no valid verdict, and not asked again: ${noRetry}` });
                    if (!once && slipped) {
                        progress(`Rigour reviewer: ${name} gave no ${current.verdict ? 'valid verdict' : 'answer'}; asking once more`);
                        // The cheap model's slip is the one escalation: the retry runs on the team's model.
                        if (cheapModel()) {
                            tier = { ...tier!, escalated: 'no valid verdict from the cheap model: retried on the team\'s model' };
                            modeRecord = { ...modeRecord, tier };
                            routed("asked again on the team's model (no valid verdict from the cheap one)");
                        }
                        current = await ask();
                    }
                    return current.verdict ?? hinted(name, current.run, { error: `${name}: no answer (exit ${current.run.exitCode}): ${current.run.stderr.trim().slice(-200)}${insideAgentNote()}` });
                }));
                // A judge that gives nothing is replaced by the next one installed, so the boundary stays up: a review ends unavailable only when every judge failed.
                const spare = ranked.order.filter(c => !reviewers.includes(c));
                for (let i = 0; i < answers.length; i++) {
                    let answer = answers[i];
                    while (!once && 'error' in answer && spare.length) {
                        // A cap that leaves no run for the spare judge is the reason the review ends here: said, not hidden.
                        const capped = noRoomForOneMore();
                        if (capped) {
                            // The cap's own words once: a judge stopped at a cap already says them.
                            answer = { error: answer.error.includes(capped) ? `${answer.error}; no other judge asked` : `${answer.error}; no other judge asked: ${capped}` };
                            break;
                        }
                        const next = spare.shift()!;
                        // Why the judge it replaces gave none, where its own output says (a refused key, a plan at its limit), stays on the record, whatever the next judge answers.
                        const hint = hintIn(answer.error) ?? refusedRun.get(reviewers[i]);
                        const earlier = hint ? ` (${reviewers[i]}: ${hint})` : '';
                        progress(`Rigour reviewer: ${reviewers[i]} gave no verdict (${answer.error}); ${next} judges instead`);
                        modeRecord = { ...modeRecord, degraded: `${modeRecord.degraded ? `${modeRecord.degraded}; ` : ''}${reviewers[i]} gave no verdict, ${next} judged instead${earlier}` };
                        reviewers[i] = next;
                        const nextBudget = shareOfCap();
                        const run = await runJudge(next, prompt, modelFor(next), nextBudget);
                        const got = answerOf(next, run.stdout);
                        spent(got.costUsd, projectedSingle);
                        const empty = emptyAnswer(next, got);
                        const stopped = stoppedByCap(next, got, nextBudget);
                        answer = stopped ?? (empty ? { error: `${next}: ${empty}` } : hinted(next, run, run.exitCode === 0 || got.text.trim() ? parseVerdict(got.text, needsPriorPoints, next, got) : { error: `${next}: no answer (exit ${run.exitCode}): ${run.stderr.trim().slice(-200)}${insideAgentNote()}` }));
                        if ('error' in answer && earlier) answer = { error: `${answer.error}${earlier}` };
                    }
                    answers[i] = answer;
                }
                const failed = answers.find(a => 'error' in a);
                if (failed && 'error' in failed) {
                    if (once) recordReviewCost();
                    return none('unavailable', failed.error, { reviewers, scope, why, pr: pr?.number, spentUsd: spentUsd() });
                }
                parts = answers.map(a => (a as { verdict: Verdict }).verdict);
                byJudge = parts.map((part, i) => ({ judge: reviewers[i], parts: [part] }));
            }
            for (const part of parts) {
                if (part.trace) labelReads(part.trace, work, changedFiles);
                attachServedRules(part, context.rules);
            }
        } finally {
            clearInterval(ticker);
        }
        // One part too: every item is tagged with who found it. No part (nothing for a model to review): an empty verdict.
        // Review points off: a judge that raised one anyway is not heard.
        if (!reviewPointsOn) for (const part of parts) part.findings = part.findings.filter(f => f.class !== 'review');
        const merged: Verdict = parts.length ? mergeVerdicts(parts) : { prior_points: [], redundant: [], reads: [], scans: [], merge_impact: [], findings: [], carried: [], resolved_previous: [], reviewers: [] };
        // A "finding" entry counts only for a finding that survives the same validation as everything shown (quote at the line).
        const survivors = (v: Verdict) => { const a = account(v, previousOpen, verify, prior); return [...a.open, ...a.advisory, ...a.notes, ...(a.reviewPoints ?? [])].filter(i => i.kind === 'finding'); };
        if (units.length) merged.coverage = await accountForUnits(merged, units, offered!.total - units.length, survivors, async missing => {
            // One follow-up run for the units the answer left out, inside the caps; what it finds counts like any finding.
            if (noRoomForOneMore()) return undefined;
            const judge = reviewers[0];
            const ask = withHost(followUpPrompt(repoRoot, head.slice(0, 9), diffFile, missing));
            progress(`Rigour reviewer: ${missing.length} changed unit(s) not accounted for; asking ${judge} about them`);
            const run = await runJudge(judge, ask, modelFor(judge));
            const answer = answerOf(judge, run.stdout);
            spent(answer.costUsd, ask.length);
            const got = parseVerdict(answer.text, false, judge, answer);
            return 'verdict' in got ? got.verdict : undefined;
        });
        const touched = scope === 'delta' ? sincePrevious : new Set<string>();
        let verdict = scope === 'delta' ? carryResolved(merged, store.readJson<Verdict>(previous!.verdict), touched) : merged;
        // What a panel's cross-examination and the second look share: one run on findings another run raised, its cost, and
        // what its answers are held to.
        const cross: Array<{ reviewer: string; cost_usd?: number; tokens?: Tokens }> = [];
        const evidenced = (answer: Answer) => !!answer.quote?.trim() && evidenceNames(answer.evidence ?? '').some(([file, line]) => verify(file, line, answer.quote));
        const previousDisputed = ((scope === 'delta' ? store.readJson<Verdict>(previous!.verdict)?.panel?.items : undefined) ?? []).filter(d => d.status === 'disputed' && d.cross?.length).map(d => d.item);
        const examine = async (name: ReviewerName, question: string, model: string | undefined, share: number | undefined, role: string, did: string): Promise<Answer[] | { noCall: string }> => {
            // The team's rubric too, as the review had it: a finding made under it is not answered without it.
            const examPrompt = withHost(teamBlock ? beforeAnswerFormat(question, teamBlock) : question);
            const run = await runJudge(name, examPrompt, model, share);
            const answer = answerOf(name, run.stdout, model);
            spent(answer.costUsd, examPrompt.length);
            cross.push({ reviewer: `${name} ${role}`, ...(answer.costUsd !== undefined ? { cost_usd: answer.costUsd } : {}), ...(answer.tokens ? { tokens: answer.tokens } : {}) });
            progress(`Rigour reviewer: ${did} (exit ${run.exitCode})`);
            // Stopped at its share, or at a cap now spent: no call at all, said so, never read as unsure.
            if (stoppedByCap(name, answer, share)) return { noCall: capStop ?? `no call: ${name} stopped at its share of the cost cap ($${(answer.costUsd ?? 0).toFixed(2)} spent of its $${(share ?? 0).toFixed(2)} share)` };
            return parseAnswers(answer.text);
        };
        // Two judges or more decide as a panel where one was asked for, each on the whole change or on its orchestrated parts.
        const panelled = settings.panel && byJudge.length > 1;
        // The model a judge's findings came from: what its record is kept for.
        const ranOn = (name: ReviewerName) => (name === reviewers[0] ? cheapModel() : undefined) ?? teamModel(name);
        if (panelled) {
            // Each judge's own blocking items, unmerged: the panel groups them into findings and decides each one. Held to the
            // touched lines as a single judge's are: what the code already had is a note, and judges agreeing is no reason to block on it.
            const aboutTheChange = prior.changed ? { ...NO_PRIOR_CHECKS, changed: prior.changed } : undefined;
            const judgeItems = byJudge.map(({ parts }) => account({ ...(parts.length === 1 ? parts[0] : mergeVerdicts(parts)), prior_points: [], carried: [], resolved_previous: [] }, undefined, verify, aboutTheChange).open);
            let reserved = 0;
            // The judges cross-examine at once: each its equal share, fixed before any starts, so which starts first decides nothing.
            const crossShare = shareOfCap(byJudge.length);
            const items = await runPanel({
                judges: byJudge.map(({ judge }) => judge),
                items: judgeItems,
                // Only what judges actually disagreed on: a finding parked by the item cap was never asked.
                previousDisputed,
                evidenced,
                touched,
                maxItems: settings.panel_max_items,
                // Judges cross-examine at the same time, checked before any starts: each one allowed is reserved (a run, and
                // its share), so together they never pass the per-review or daily caps.
                capped: () => {
                    if (tooSmall(crossShare)) return `the cost caps leave less than $${MIN_RUN_USD.toFixed(2)} for each cross-examination (${capsLeftNote()})`;
                    const held = reserved * (crossShare ?? 0);
                    const today = store.spend();
                    const reason = capStop ?? overBudget({ runs: today.runs + inFlightRuns + reserved, usd: today.usd + inFlightUsd + held }, caps, 1, tally.usd + inFlightUsd + held);
                    if (!reason) reserved++;
                    return reason;
                },
                ask: (judge, asked) => {
                    const name = judge as ReviewerName;
                    reserved--;
                    return examine(name, crossExamPrompt(repoRoot, head.slice(0, 9), diffFile, asked), settings.cross_models[name] ?? modelFor(name), crossShare, 'cross-exam', `${name} cross-examined ${asked.length} finding(s)`);
                },
            });
            verdict = { ...verdict, panel: { judgeItemIds: judgeItems.flat().map(item => item.id), items }, reviewers: [...(verdict.reviewers ?? []), ...cross] };
            store.recordJudges(checksOf(items, vendorOf, ranOn));
        }
        if (settings.second_look && !panelled && parts.length) {
            // Only what this review would newly block on: not a human's point, and not an item an earlier round left open.
            const earlier = new Set((previousOpen ?? []).map(item => item.id));
            const blocking = decide(verdict, previousOpen, verify, prior, dismissals).open.filter(item => item.kind === 'finding' && !earlier.has(item.id));
            if (blocking.length) {
                // Another vendor's judge looks, when one is listed, installed and has room on its plan: a judge tends to agree
                // with itself. Else a fresh run of the one that reviewed.
                const raised = new Set(blocking.flatMap(item => (item.reviewer ? judgesNamed(item.reviewer) : [reviewers[0]]).map(vendorOf)));
                const by = ranked.order.find(name => !raised.has(vendorOf(name)) && !limited.has(name)) ?? reviewers[0];
                const ask = (name: ReviewerName) => async (asked: OpenItem[]) => {
                    // The team's model, never the cheap tier's: a look that can lift a block is not the place to save.
                    const model = settings.cross_models[name] ?? settings.models[name] ?? (name === 'claude' ? settings.model : undefined);
                    return examine(name, secondLookPrompt(repoRoot, head.slice(0, 9), diffFile, asked), model, shareOfCap(), 'second look', `${name} looked again at ${asked.length} finding(s) that would block`);
                };
                const lookWith = (name: ReviewerName) => secondLook({ judge: reviewers[0], by: name, items: blocking, previousDisputed, touched, maxItems: settings.panel_max_items, evidenced, capped: noRoomForOneMore, ask: ask(name) });
                let look = await lookWith(by);
                // It said nothing usable (not signed in, at its limit): the judge that reviewed looks, as without another one.
                if (by !== reviewers[0] && look.silent && !noRoomForOneMore()) look = await lookWith(reviewers[0]);
                verdict = { ...verdict, panel: { judgeItemIds: blocking.map(item => item.id), items: look.decided }, reviewers: [...(verdict.reviewers ?? []), ...cross] };
                store.recordJudges(checksOf(look.decided, vendorOf, ranOn));
                modeRecord = { ...modeRecord, secondLook: look.record };
            }
        }
        const raw = decide(verdict, previousOpen, verify, prior, dismissals);
        // What is stored, printed and posted is redacted; the verdict keeps which redacted quotes this review confirmed.
        // Readiness also verifies quotes. Retain its confirmations alongside the other evidence before redaction.
        if (goalOn && verdict.goal?.length) goalAnswers(verdict.goal, verify);
        const safe = redactDeep(verdict);
        if (safe.count) modeRecord = { ...modeRecord, caveats: [...(modeRecord.caveats ?? []), redactionCaveat(safe.count)!] };
        if (hostTools) modeRecord = { ...modeRecord, context: { ...modeRecord.context, tools: { given: modeRecord.context!.tools!.given, called: hostTools.calls } } };
        const uncounted = unpricedCaveat(unpriced);
        if (uncounted) modeRecord = { ...modeRecord, caveats: [...(modeRecord.caveats ?? []), uncounted] };
        verdict = confirming.confirmed().length ? { ...safe.value, redacted_quotes: confirming.confirmed() } : safe.value;
        const accounted = redactDeep(raw).value;
        // Said every run where the reviews carry labels, so a matcher that takes none is visible rather than silent.
        if (accounted.labels?.served) progress(`Rigour reviewer: ${accounted.labels.taken} of ${verdict.prior_points.length} prior point(s) took the review's own severity label (${accounted.labels.served} labelled line(s)); the judge read ${accounted.labels.disagreed} otherwise`);
        store.writeJson(verdictFile, { ...verdict, inputs: { head, base: baseSha, scope, why, mode: modeRecord, reviewers, versions: reviewerVersions, authors: [...authors], fingerprint, human_reviews: reviews.count, reviews_before: options.reviewsBefore ?? null, since: previous?.head ?? null, at: new Date().toISOString(), body_sha256: bodySha256 } });
        store.writeJson(openFile, accounted.open);
        store.writeJson(store.decidedPath(verdictFile), accounted);
        recordReviewCost();
        if (branch !== 'HEAD') store.recordBranch(branch, { head, verdict: verdictFile, mode: scope, rulesHash, reviewsKey: reviews.key, inputsKey });
        if (contentKey) {
            const cited = [...new Set(verdict.findings.map(f => f.file).filter((file): file is string => !!file))];
            store.recordContent(contentKey, { verdict: verdictFile, head, at: new Date().toISOString(), cited: await baseBlobs(git, baseSha, cited) });
        }
        return { ...withRecord(accounted, verdict, false), spentUsd: spentUsd() };
    } finally {
        pool?.close();
        hostTools?.close();
        fs.rmSync(work, { recursive: true, force: true });
        unregisterWork();
    }
}

/** The accounting a verdict leads to: with a panel, only what it confirmed blocks; a finding the team dismissed never blocks. */
function decide(verdict: Verdict, previousOpen: OpenItem[] | undefined, verify: (file: string, line: number | undefined) => boolean, prior: PriorChecks, dismissals: ReviewDismissal[]): Decided {
    const accounted = account(verdict, previousOpen, verify, prior);
    const decided = verdict.panel
        ? applyPanel(accounted, new Set(verdict.panel.judgeItemIds), verdict.panel.items, { earlier: new Set((previousOpen ?? []).map(item => item.id)), dismissed: item => !!dismissedAs(item, dismissals) })
        : { ...accounted, disputed: [], dropped: [] };
    return redismiss({ ...decided, dismissed: [] }, dismissals);
}

/** A finding the team dismissed leaves what blocks, now: at decision time and when a stored decision is read again. */
function redismiss(decided: Decided, dismissals: ReviewDismissal[]): Decided {
    const dismissed = decided.open.filter(item => dismissedAs(item, dismissals));
    return dismissed.length ? { ...decided, open: decided.open.filter(item => !dismissed.includes(item)), dismissed: [...decided.dismissed, ...dismissed] } : decided;
}

/** Every `file:line` an answer quotes. */
function evidenceNames(text: string): Array<[string, number]> {
    return [...text.matchAll(/([\w./-]+\.[A-Za-z0-9]+):(\d+)/g)].map(m => [m[1], Number(m[2])]);
}

type Decided = Accounting & { disputed: OpenItem[]; dropped: OpenItem[]; dismissed: OpenItem[] };

/**
 * Why today's caps leave no room for one more reviewer run in this repository, or nothing when they do: what the push
 * gate asks before it starts a background review, so the agent is told a skip instead of "it runs in the background".
 */
export async function reviewerCapReached(cwd: string, config: Config, exec: Exec = defaultExec): Promise<string | undefined> {
    const store = await VerdictStore.open(cwd, exec);
    return store ? overBudget(store.spend(), capOrigin(resolveReviewer(config), cwd), 1) : undefined;
}

/** What was asked and where the choice came from, before anything has run. */
/** A judge's variables: the adapter's own isolation, then this profile's (a Codex home). */
function judgeEnv(name: ReviewerName, isolated: JudgeIsolation | undefined, tools: HostTools | undefined): { env?: Record<string, string> } {
    const env = { ...ADAPTERS[name].env, ...isolated?.env, ...(tools && TAKES_HOST_TOOLS.has(name) ? hostToolsEnv(tools) : {}) };
    return Object.keys(env).length ? { env } : {};
}

function askedOnly(settings: ResolvedReviewer): ModeRecord {
    const asked = settings.panel ? 'panel' : settings.mode;
    const source = settings.panel ? settings.source.panel : settings.source.mode;
    return { asked, ran: asked, source, ...(settings.refused.length ? { refused: settings.refused } : {}) };
}

/** The mode asked for and the one the installed reviewers allow: a panel or full review needs two vendors. */
function modeRan(settings: ResolvedReviewer, reviewers: ReviewerName[], candidates: ReviewerName[], installed: Map<ReviewerName, Installed>, skippedBy: Map<ReviewerName, string> = new Map()): ModeRecord {
    const record = askedOnly(settings);
    if (settings.mode !== 'full' || reviewers.length >= settings.judges) return record;
    const missing = candidates.filter(name => !installed.has(name) && !skippedBy.has(name)).map(name => ADAPTERS[name].binary);
    // Each skipped judge with its own reason: under a profile, offline, refused for its config, or too old.
    const notRun = [...(missing.length ? [`not installed: ${missing.join(', ')}`] : []), ...candidates.flatMap(name => skippedBy.get(name) ?? [])];
    const degraded = `${settings.judges} judges asked, ${reviewers.join(' and ')} could run (${notRun.length ? notRun.join('; ') : 'no other vendor in review.reviewer.reviewers'})`;
    return { ...record, ran: reviewers.length > 1 ? record.asked : 'single', degraded };
}

/**
 * Before any checkout or typed review: whether this push gets a model review at all (an open, ready
 * pull request, `on_push`). The background job asks first, so a push nobody will read costs one lookup.
 */
export async function pushReviewSkip(cwd: string, branch: string, head: string, config: Config, exec: Exec = defaultExec): Promise<string | undefined> {
    const settings = resolveReviewer(config);
    const gh = ghFor(cwd, exec, await githubEnv(cwd, config.review?.github_account ?? process.env.RIGOUR_GITHUB_ACCOUNT, exec));
    const found = await findPullRequest(gh, branch, head, undefined);
    if (found.error) return undefined; // the review itself reports a lookup that failed, as unavailable
    return skipReason(settings.on_push, branch, found.pr);
}

/** Why no model is asked at this push: `review.reviewer.on_push` and whether someone will read the push (an open, non-draft pull request). */
/** What each tool call of a run read: one of Rigour's own input files, a file the change touched, another file, git, or a search. */
function labelReads(trace: RunTrace, work: string, changed: string[]): void {
    const touched = new Set(changed);
    for (const call of trace.calls) {
        const target = call.target.replace(/\\/g, '/');
        call.category = target.startsWith(work.replace(/\\/g, '/')) ? 'rigour-input'
            : call.tool === 'Bash' && /^git\b/.test(target) ? 'git'
                : call.tool === 'Grep' || call.tool === 'Glob' ? 'search'
                    : call.tool === 'Read' ? ([...touched].some(f => target.endsWith(`/${f}`) || target === f) ? 'changed-file' : 'other-file')
                        : 'other';
    }
}

function skipReason(onPush: 'background' | 'wait' | 'off', branch: string, pr: PullRequest | undefined): string | undefined {
    if (onPush === 'off') return 'review.reviewer.on_push is off: run `rigour review --reviewer`';
    if (!pr) return `no pull request for ${branch} yet; the review runs once one is open and ready, or now with \`rigour review --reviewer\``;
    if (pr.draft) return `pull request #${pr.number} is a draft; the review runs once it is ready, or now with \`rigour review --reviewer\``;
    if (pr.state !== 'open') return `pull request #${pr.number} is ${pr.state}`;
    return undefined;
}


function result(accounted: Decided, verdict: Verdict, reviewers: ReviewerName[], scope: 'full' | 'delta', why: string, cached: boolean, reviews: HumanReviews, pr: PullRequest | undefined, mode: ModeRecord, dismissable: boolean): ReviewerResult {
    const cost = (verdict.reviewers ?? []).map(r => r.cost_usd).filter((c): c is number => typeof c === 'number');
    const used = (verdict.reviewers ?? []).map(r => r.tokens).filter((t): t is Tokens => !!t);
    return {
        outcome: accounted.open.length ? 'findings' : 'passed',
        items: accounted.open,
        unverified: accounted.unverified,
        resolved: accounted.resolved,
        answerInReply: accounted.answerInReply,
        notes: accounted.notes,
        advisory: accounted.advisory,
        reviewPoints: accounted.reviewPoints ?? [],
        reviewPointsHidden: accounted.reviewPointsHidden ?? 0,
        reviewPointsOutside: accounted.reviewPointsOutside ?? 0,
        disputed: accounted.disputed,
        dropped: accounted.dropped,
        dismissed: accounted.dismissed,
        ...(verdict.panel ? { panel: verdict.panel.items } : {}),
        reviewers,
        scope,
        why,
        ...(cost.length ? { costUsd: cost.reduce((a, b) => a + b, 0) } : {}),
        ...(used.length ? { tokens: sumTokens(used) } : {}),
        runs: (verdict.reviewers ?? []).length,
        ...(verdict.rules?.length ? { rules: { checked: verdict.rules.length, followed: verdict.rules.filter(r => r.status === 'followed').length, broken: verdict.rules.filter(r => r.status === 'broken').length, notApplicable: verdict.rules.filter(r => r.status === 'not-applicable').length } } : {}),
        mode,
        dismissable,
        cached,
        ...(reviews.label ? { previousReview: reviews.label } : {}),
        ...(pr ? { pr: pr.number } : {}),
        ...(pr?.title ? { prTitle: pr.title } : {}),
    };
}

/** Whether a tool call's target (a path, a glob, a shell command) names a repository file. */
function names(target: string, file: string): boolean {
    const at = target.indexOf(file);
    if (at < 0) return false;
    const before = target[at - 1];
    const after = target[at + file.length];
    return (before === undefined || /[\s/'"=]/.test(before)) && (after === undefined || /[\s'":)]/.test(after));
}

/** The reviewable diff as content: each file's path and its before and after blobs, sorted. Lockfiles and generated files are left out. */
function reviewableBlobs(diff: string): string {
    const files: string[] = [];
    for (const block of diff.split(/^(?=diff --git )/m)) {
        const file = /^diff --git a\/.+? b\/(.+)$/m.exec(block)?.[1];
        if (!file || skipped(file)) continue;
        files.push(`${file} ${/^index ([0-9a-f]+\.\.[0-9a-f]+)/m.exec(block)?.[1] ?? 'no-index'}`);
    }
    return files.sort().join('\n');
}

/** Each file's blob at `commit`, in one `git ls-tree`; a file the commit does not have is ''. */
async function baseBlobs(git: (args: string[]) => Promise<string>, commit: string, files: string[]): Promise<Record<string, string>> {
    const blobs: Record<string, string> = Object.fromEntries(files.map(file => [file, '']));
    if (files.length === 0) return blobs;
    for (const line of (await git(['ls-tree', commit, '--', ...files])).split('\n')) {
        const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
        if (m && m[2] in blobs) blobs[m[2]] = m[1];
    }
    return blobs;
}

function sameBlobs(a: Record<string, string>, b: Record<string, string>): boolean {
    return Object.keys(a).every(file => a[file] === b[file]);
}

/**
 * Accounts for every changed unit given to the reviewer: the units its answer left out get one follow-up run (`ask`,
 * undefined when the caps leave none), whose findings and entries join the verdict; any still left out are not
 * reviewed, and said so.
 */
async function accountForUnits(verdict: Verdict, units: ChangedUnit[], notOffered: number, survivors: (verdict: Verdict) => Array<{ file?: string; line?: number }>, ask: (missing: ChangedUnit[]) => Promise<Verdict | undefined>): Promise<Coverage> {
    let missing = unaccounted(units, verdict.functions ?? [], survivors(verdict));
    let followUp = false;
    if (missing.length) {
        const more = await ask(missing);
        followUp = true;
        if (more) {
            verdict.functions = [...(verdict.functions ?? []), ...(more.functions ?? []).map(f => ({ ...f, reviewer: more.reviewer }))];
            verdict.findings = [...verdict.findings, ...more.findings.map(f => ({ ...f, reviewer: more.reviewer }))];
            verdict.reviewers = [...(verdict.reviewers ?? []), { reviewer: `${more.reviewer} coverage`, ...(more.cost_usd !== undefined ? { cost_usd: more.cost_usd } : {}), ...(more.tokens ? { tokens: more.tokens } : {}) }];
            missing = unaccounted(units, verdict.functions, survivors(verdict));
        }
    }
    return { units: units.length, notOffered, accounted: units.length - missing.length, notReviewed: missing.map(unitLabel), followUp };
}

/** The tokens of several runs together, the cache's share kept when any run reported one. */
function sumTokens(used: Tokens[]): Tokens {
    const total = used.reduce((a, b) => ({ input: a.input + b.input, output: a.output + b.output, cacheRead: (a.cacheRead ?? 0) + (b.cacheRead ?? 0), cacheWrite: (a.cacheWrite ?? 0) + (b.cacheWrite ?? 0) }), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    return { input: total.input, output: total.output, ...(total.cacheRead ? { cacheRead: total.cacheRead } : {}), ...(total.cacheWrite ? { cacheWrite: total.cacheWrite } : {}) };
}
