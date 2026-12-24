/**
 * `rigour review`: quality gates on a change, filtered to the lines it touches.
 *
 * The review itself is core's reviewChange(), shared with the MCP
 * `rigour_review` tool, so the same change gets the same verdict everywhere.
 * The diff comes from --diff, else from stdin, else from git: uncommitted
 * work by default, or the branch against --base (a pull request).
 *
 * Usage:
 *   rigour review                         # uncommitted changes, from git
 *   rigour review --base main --json      # this branch against main
 *   git diff | rigour review --json
 *   rigour review --diff changes.patch
 */
import { execFileSync } from 'child_process';
import fs from 'fs-extra';
import path from 'path';
import chalk from 'chalk';
import { acrossFor, acrossForJudge, acrossHeading, acrossJson, acrossLines, acrossSays, type Across, appendTaskEvent, lastBranchEvent, trustLessonsAt, learningUsage, readiness, readinessJson, storedReviewerResult, type Config, buildReviewTask, costBucket, diffFromGit, durationBucket, flushDailyUsage, Logger, LogLevel, resolveDeepOptions, trackUsage, resolveSwitch, reviewChange, toReviewFinding, findingKey, typedChecksReason, GitDiffError, gitSourceProblem, mergeBaseOf, receiptReport, recordPrCatches, diffInScope, normalizeScopePatterns, leaveCheckoutOffPath } from '@rigour-labs/core';
import type { DeepOptions, DiffSource, QualityReceipt, Readiness, ReviewerResult, ReviewResult } from '@rigour-labs/core';
import { goalReport, type GoalReport } from './review-goal.js';
import { receiptFor } from './review-receipt.js';
import { reviewStatus } from './review-status.js';
import { testChangeLines, testChangesBlock, testChangeSummary } from './review-test-changes.js';
import { reviewRevision, whatWasChecked, type Checked } from './review-checked.js';
import { printReviewer, printStatus, reviewerBase, reviewerFor, reviewerJson } from './review-reviewer.js';
import { printHuman, type HumanContext } from './review-human.js';
import { printScope } from './review-scope.js';
import { reviewConfig, UsageError } from './review-config.js';
import { deepProvider } from './deep-provider.js';
import { buildCiReviewSummary, renderGithubSummary } from './review-summary.js';
import { EXIT_PASS, EXIT_FAIL, EXIT_CONFIG_ERROR, EXIT_INTERNAL_ERROR } from './exit-codes.js';
import { scoreNote } from './score-note.js';
import { printReadiness, readinessSummary } from './review-readiness.js';
import { storedVerdictDistrust } from './review-stored-trust.js';

export interface ReviewOptions {
    json?: boolean;
    ci?: boolean;
    githubSummary?: boolean;
    config?: string;
    diff?: string;       // path to diff file
    base?: string;       // review this branch against a base ref
    files?: string;      // comma-separated explicit file list
    deep?: boolean;
    pro?: boolean;
    max?: boolean;
    modelPath?: string;
    prBody?: string;     // path to a file with the PR description
    goal?: boolean;      // --goal / --no-goal: check the change against the goal its description declares
    diffTests?: boolean; // run changed functions before and after the change
    independent?: boolean; // ignore self-reported reviews (ledger, reviewed.json)
    apiKey?: string;
    provider?: string;
    apiBaseUrl?: string;
    modelName?: string;
    reviewer?: boolean;  // run the reviewer (every human review, diff, repo rules) after the rules
    full?: boolean;      // with --reviewer: two vendors, verdicts merged (the step before asking a person to look)
    single?: boolean;    // with --reviewer: one judge for this run
    panel?: boolean;     // removed with the panel; accepted so a script that passes it still runs
    orchestrator?: boolean; // removed with the orchestrator; accepted for the same reason
    contextFile?: string; // with --reviewer: a file of facts for the judges (CI results, a ticket, production numbers)
    related?: string[];  // with --reviewer: checkouts of related repositories the judges may read
    mcp?: string;        // with --reviewer: a file naming MCP servers and the read-only tools the judges may call
    findEverything?: boolean; // with --reviewer: every real point, none of them blocking
    blind?: boolean;     // with --reviewer: no pull request lookup, description or human reviews (RIGOUR_REVIEWER_BLIND=1 too)
    status?: boolean;    // what the background reviewer has done for this branch
    all?: boolean;       // every finding, not the first five
    notes?: boolean;     // list the notes that never block
    receipt?: boolean;   // the receipt of agent reviews, even before agents have reviewed anything here
    scope?: string | boolean;  // a fix round's files no point of the review cited (review-scope.ts)
    scopeReview?: string;
}

export async function reviewCommand(cwd: string, options: ReviewOptions = {}) {
    const started = Date.now();
    leaveCheckoutOffPath(cwd);
    if (options.status) process.exit(await printStatus(cwd, !!options.json));
    // A person reads the verdict, not each gate's progress; warnings and errors still show.
    if (!options.ci && !options.json && !options.githubSummary) Logger.setLevel(LogLevel.WARN);
    try {
        if (options.scope !== undefined) process.exit(await printScope(cwd, options));
        // Outside git, or with a base that is not here, one line that says what to run instead, before git's own error.
        if (!options.diff && !readsStdinDiff(options, stdinStat())) {
            const problem = gitSourceProblem(cwd, { base: options.base, command: 'rigour review', otherwise: '--diff <file>' });
            if (problem) throw new UsageError(problem);
        }
        // An independent PR review trusts Rigour's settings as of the base, not as the PR left them.
        const trustedRef = options.independent && options.base ? mergeBaseOf(cwd, options.base) : undefined;
        if (trustedRef) trustLessonsAt(cwd, trustedRef);
        if (options.findEverything && !options.reviewer) throw new UsageError('--find-everything is for the model reviewer: add --reviewer.');
        if ((options.contextFile || options.related || options.mcp) && !options.reviewer) throw new UsageError('--context-file, --related and --mcp are for the model reviewer: add --reviewer.');
        if (options.panel) console.error(chalk.yellow('--panel does nothing: the panel was removed. --full asks two judges.'));
        if (options.orchestrator) console.error(chalk.yellow('--orchestrator does nothing: the orchestrator was removed. One judge reads the whole change.'));
        const config = await reviewConfig(cwd, options, trustedRef);
        const diff = await readDiff(cwd, options);
        const isDeep = !!options.deep || !!options.pro || !!options.max || !!options.apiKey;
        if (options.diffTests && !options.max && !options.apiKey) {
            throw new UsageError('--diff-tests needs a model that can propose test inputs: add --max, or -k for a cloud model.');
        }
        if (!options.ci && !options.json && !options.githubSummary && isDeep) console.log(chalk.blue.bold('Deep analysis enabled.\n'));
        const source = options.base ? { mode: 'base' as const, base: options.base } : { mode: 'working' as const };
        const goal = resolveSwitch('goal', config, options.goal);
        const goalDescription = goal.enabled ? readPrBody(cwd, options) : undefined;
        const recordComparison = !!options.base && !options.files && diff === undefined && config.gates.verification_integrity.enabled;
        const startRevision = recordComparison ? reviewRevision(cwd, options) : undefined;
        const result = await reviewChange({
            cwd, config, diff, source,
            files: options.files ? options.files.split(',').map(f => f.trim()).filter(Boolean) : undefined,
            diffTests: !!options.diffTests,
            deep: isDeep ? deepOptions(cwd, options) : undefined,
            trustedRef,
            typed: true,
            // An independent review (of someone else's checkout, often) keeps nothing in your own ~/.rigour database.
            record: !options.independent,
            ...(goalDescription !== undefined ? { goalDescription } : {}),
        });
        // The checkout's event log is its own agents' history: an independent review of it writes nothing there.
        if (options.base && !options.independent) recordPrCatches(cwd, result.findings);
        const receipt = receiptFor(cwd, await inScope(cwd, diff ?? changeDiff(cwd, source), options.files), config, !!options.independent);
        // Someone else's checkout, a patch or a list of files is not a branch of a feature: only this repository's own work is followed.
        const across = options.independent || options.diff || options.files || diff !== undefined ? undefined
            : await acrossFor(config, { cwd, diff: changeDiff(cwd, source) ?? '', github: true, ...(options.base ? { base: mergeBaseOf(cwd, options.base) } : {}) });
        const reviewer = options.reviewer ? await reviewerFor(cwd, reviewerBase(cwd, options.base), config, !!options.full, options.single ? { mode: 'single' } : {}, result, { goal: options.goal, blind: !!options.blind, trustedRef, ci: !!options.ci, independent: !!options.independent, pr: pullRequestUnderReview(options), contextFile: options.contextFile, related: options.related, mcp: options.mcp, findEverything: options.findEverything, across: acrossForJudge(across) }) : undefined;
        const checked = options.json || recordComparison ? whatWasChecked(cwd, options, trustedRef, result) : undefined;
        if (startRevision?.head_sha && checked?.head_sha === startRevision.head_sha && checked.base_sha && checked.base_sha === startRevision.base_sha && !startRevision.uncommitted && !checked.uncommitted) {
            if (result.testChanges) result.testChanges.revisions = { base: checked.base_sha, head: checked.head_sha };
            const pull = process.env.GITHUB_EVENT_PATH ? readPullRequest(cwd, {}, process.env) : undefined;
            const pr = pull?.head === checked.head_sha ? pull.number : undefined;
            const event = { ...(pr ? { pr } : {}), kind: 'test-comparison' as const, head: checked.head_sha, base: checked.base_sha,
                summary: testChangeSummary(result.testChanges), lines: testChangeLines(result.testChanges), independent: !!trustedRef };
            const last = lastBranchEvent(cwd, event.kind);
            if (!last || last.pr !== pr || last.head !== event.head || last.base !== event.base || last.independent !== event.independent
                || last.summary !== event.summary || JSON.stringify(last.lines) !== JSON.stringify(event.lines)) appendTaskEvent(cwd, event);

        }
        // A branch review that did not ask for the reviewer reads the verdict the push already stored for this commit, if any;
        // never in an enforcing run or CI, where it may have been imported from a cache a pull request can write.
        const notTrusted = reviewer ? undefined : storedVerdictDistrust(options);
        const stored = reviewer || notTrusted ? undefined : await storedReviewerResult(cwd, options.diff || options.files ? undefined : options.base);
        const ready = readiness({ review: result, reviewer: reviewer ?? stored, receipt, description: readPullRequest(cwd, options, process.env)?.body, reviewerAsked: !!options.reviewer, storedNotTrusted: notTrusted });
        await print({ result, ready, receipt, reviewer, checked, across, goal: goalReport(goal, goalDescription, result) }, options, { cwd, scope: scopeOf(options), commits: commitsOf(cwd, options.base), ms: Date.now() - started });
        if (!isDeep && !receipt && !options.ci && !options.json && !options.githubSummary) {
            hintReviewTask(cwd, diff ?? diffFromGit(cwd, source), config.gates.deep?.router);
        }
        await reportUsage(result, isDeep, options, Date.now() - started, cwd, config);
        process.exit(exitCodeFor(reviewStatus(result, reviewer)));
    } catch (error: any) {
        fail(error, options);
    }
}

/** --diff, else piped input, else undefined (core then takes the diff from git). */
async function readDiff(cwd: string, options: ReviewOptions): Promise<string | undefined> {
    if (options.diff) {
        const diffPath = path.resolve(cwd, options.diff);
        if (!(await fs.pathExists(diffPath))) throw new UsageError(`Diff file not found: ${diffPath}`);
        return fs.readFile(diffPath, 'utf-8');
    }
    if (!readsStdinDiff(options, stdinStat())) return undefined;
    const piped = await readStdin();
    return piped.trim() ? piped : undefined;
}

/**
 * Piped input is the diff only when no other source was named (--base,
 * --files) and stdin is a pipe or a redirected file. Agents and hooks run
 * commands with stdin left open on a socket that never ends; reading it
 * would wait forever.
 */
export function readsStdinDiff(options: ReviewOptions, stdin: Pick<fs.Stats, 'isFIFO' | 'isFile'> | undefined): boolean {
    if (options.base || options.files) return false;
    return !!stdin && (stdin.isFIFO() || stdin.isFile());
}

function stdinStat(): fs.Stats | undefined {
    try {
        return fs.fstatSync(0);
    } catch {
        return undefined;
    }
}

async function readStdin(): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf-8');
}

/**
 * What the change intends: --pr-body, else the pull request in a GitHub Actions
 * event. It is reference for the max and cloud tiers, never required.
 */
export function readPrBody(cwd: string, options: ReviewOptions, env: NodeJS.ProcessEnv = process.env): string | undefined {
    const pr = readPullRequest(cwd, options, env);
    // A --pr-body file is the description as written, an empty one included: the goal check then says it declares nothing.
    if (options.prBody) return pr?.body;
    return pr ? [pr.title, pr.body].filter(Boolean).join('\n\n') || undefined : undefined;
}

/**
 * The pull request a GitHub Actions run is for. Its checkout is a merge commit on no branch, which GitHub finds no pull
 * request by, so the reviewer is told the number.
 */
function pullRequestUnderReview(options: ReviewOptions): number | undefined {
    return process.env.GITHUB_ACTIONS === 'true' ? readPullRequest('', { ...options, prBody: undefined }, process.env)?.number : undefined;
}

/** The pull request's title and body: --pr-body is the body alone; a GitHub Actions event has both. */
function readPullRequest(cwd: string, options: ReviewOptions, env: NodeJS.ProcessEnv): { title?: string; body?: string; number?: number; head?: string } | undefined {
    if (options.prBody) {
        const bodyPath = path.resolve(cwd, options.prBody);
        if (!fs.existsSync(bodyPath)) throw new UsageError(`PR body file not found: ${bodyPath}`);
        return { body: fs.readFileSync(bodyPath, 'utf-8') };
    }
    if (!env.GITHUB_EVENT_PATH) return undefined;
    try {
        const pr = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf-8')).pull_request;
        return pr ? { title: pr.title || undefined, body: pr.body || undefined, number: Number.isInteger(pr.number) ? pr.number : undefined, head: pr.head?.sha } : undefined;
    } catch {
        return undefined;
    }
}

function deepOptions(cwd: string, options: ReviewOptions): Omit<DeepOptions, 'focusLines' | 'removedLines'> {
    const resolved = resolveDeepOptions({
        apiKey: options.apiKey, provider: options.provider, apiBaseUrl: options.apiBaseUrl, modelName: options.modelName,
    });
    return {
        enabled: true,
        pro: !!options.pro,
        max: !!options.max,
        modelPath: options.modelPath,
        prBody: readPrBody(cwd, options),
        ...deepProvider(options.provider, resolved.provider, resolved.apiKey),
        apiBaseUrl: resolved.apiBaseUrl,
        modelName: resolved.modelName,
        independent: !!options.independent,
    };
}

/** Everything one review produced, as the outputs print it. */
interface Outcome {
    result: ReviewResult;
    ready: Readiness;
    receipt: QualityReceipt | null;
    reviewer: ReviewerResult | undefined;
    checked: Checked | undefined;
    goal: GoalReport | undefined;
    across: Across | undefined;
}

async function print(outcome: Outcome, options: ReviewOptions, context: Omit<HumanContext, 'receipt'>): Promise<void> {
    const { result, ready, receipt, reviewer, goal } = outcome;
    const summary = buildCiReviewSummary(result.findings, result.report?.failures.length ?? 0, result.changedLines,
        result.unlocated + result.fileFindings.length);
    if (options.json) return writeJson(outcome, summary);
    if (goal?.refused.length && !options.githubSummary) console.error(chalk.yellow(`Goal check: ${goal.refused.join('; ')}`));
    if (result.diffTestsRefused) console.error(chalk.yellow(result.diffTestsRefused));
    const testLines = testChangesBlock(result.testChanges, !!(options.githubSummary || options.ci));
    if (testLines.length && (options.githubSummary || options.ci)) console.log(testLines.join('\n'));
    if (options.githubSummary || options.ci) {
        // The machine-read outputs say why a review is not a pass on stderr; the human one says it in its verdict.
        if (result.deepError) console.error(chalk.red(`Deep analysis did not run: ${result.deepError}`));
        if (result.gateErrors.length) console.error(chalk.yellow(`Checks that could not run, so this is not a pass: ${result.gateErrors.join(', ')}${typedChecksReason(result) ? ` (${typedChecksReason(result)})` : ''}`));
        if (options.githubSummary) return void console.log(renderGithubSummary(summary) + readinessSummary(ready));
        printCi(result);
        return printReadiness(ready, false);
    }
    printHuman(result, { ...context, receipt, nothingHint: nothingToReviewHint(options), afterHeader: testLines, all: options.all, notes: options.notes, showReceipt: options.receipt, ...(reviewer?.outcome === 'unavailable' ? { reviewerUnavailable: reviewer.reason ?? 'no reviewer ran' } : {}) });
    printAcross(outcome.across);
    if (reviewer) printReviewer(reviewer, { notes: options.notes });
    // The table only with --all: by default the line and what it means (docs/CI.md).
    if (result.report) printReadiness(ready, true, undefined, { table: !!options.all });
}

/** Where the change reaches another repository: advice, so it is said beside the verdict and never part of it. */
function printAcross(across: Across | undefined): void {
    if (!acrossSays(across)) return;
    console.log(chalk.yellow(acrossHeading(across)));
    for (const line of acrossLines(across)) console.log(line.startsWith('- ') ? chalk.yellow(`    ${line.slice(2)}`) : chalk.dim(`    ${line}`));
    console.log('');
}

/** What to run instead when there is nothing to review: the other source, by what this run read. */
function nothingToReviewHint(options: ReviewOptions): string | undefined {
    if (options.diff || options.files) return undefined;
    return options.base
        ? `Nothing on this branch since ${options.base}. Run it on your feature branch, or review uncommitted work with: rigour review`
        : 'No uncommitted changes. To review a branch against the one it will merge into: rigour review --base <branch>';
}

function scopeOf(options: ReviewOptions): string {
    if (options.diff) return 'the diff';
    return options.base ? `this branch against ${options.base}` : 'your uncommitted changes';
}

/** Commits on the branch since it left the base; undefined for uncommitted work or outside git. */
function commitsOf(cwd: string, base: string | undefined): number | undefined {
    if (!base) return undefined;
    try {
        const merged = mergeBaseOf(cwd, base);
        const count = Number(execFileSync('git', ['rev-list', '--count', `${merged}..HEAD`], { cwd, encoding: 'utf8' }).trim());
        return Number.isFinite(count) && count > 0 ? count : undefined;
    } catch {
        return undefined;
    }
}

/** The change as git sees it, for the receipt; undefined outside a git repository. */
function changeDiff(cwd: string, source: DiffSource): string | undefined {
    try {
        return diffFromGit(cwd, source);
    } catch {
        return undefined;
    }
}

/** The diff cut to --files, as the review itself is (reviewChange): the receipt counts only what was reviewed. */
async function inScope(cwd: string, diff: string | undefined, files: string | undefined): Promise<string | undefined> {
    const named = files?.split(',').map(f => f.trim()).filter(Boolean) ?? [];
    return diff !== undefined && named.length ? diffInScope(diff, await normalizeScopePatterns(cwd, named)) : diff;
}

function writeJson({ result, ready, receipt, reviewer, checked, goal, across }: Outcome, summary: ReturnType<typeof buildCiReviewSummary>): Promise<void> {
    const stats = result.report?.stats;
    const json = JSON.stringify({
        status: reviewStatus(result, reviewer),
        readiness: readinessJson(ready),
        ...(result.testChanges ? { test_changes: result.testChanges } : {}),
        ...(checked ? { checked } : {}),
        ...(goal ? { goal } : {}),
        score: stats?.score ?? 100,
        ai_health_score: stats?.ai_health_score,
        structural_score: stats?.structural_score,
        total_failures: result.report?.failures.length ?? 0,
        filtered_failures: result.findings.length,
        unlocated_failures: result.unlocated,
        ci_summary: summary,
        ...(stats?.deep ? { deep: stats.deep } : {}),
        failures: result.findings.map(f => ({ ...toReviewFinding(f), checks: result.findingChecks?.[findingKey(f)] })),
        checks_run: result.checksRun ?? [],
        file_findings: result.fileFindings.map(toReviewFinding),
        context_findings: result.contextFindings.map(toReviewFinding),
        advisory: result.advisory.map(toReviewFinding),
        muted: result.muted,
        dismissed: result.dismissed,
        preexisting: result.preexisting,
        rules: result.rules ?? [],
        rules_unplaced: result.rulesUnplaced ?? 0,
        rules_dropped: result.rulesDropped ?? [],
        control_files_changed: result.controlFilesChanged,
        hints: result.hints,
        gate_errors: result.gateErrors,
        ...(result.typedError ? { typed_error: result.typedError } : {}),
        ...(result.typedNotRun ? { typed_not_run: result.typedNotRun } : {}),
        ...(result.typedNotJudged ? { typed_not_judged: result.typedNotJudged } : {}),
        ...(result.diffTestsRefused ? { diff_tests_refused: result.diffTestsRefused } : {}),
        ...(acrossSays(across) ? { other_repositories: acrossJson(across) } : {}),
        ...(receipt ? { receipt: receiptReport(receipt) } : {}),
        ...(reviewer ? { reviewer: reviewerJson(reviewer) } : {}),
    }, null, 2);
    return new Promise(resolve => process.stdout.write(json + '\n', () => resolve()));
}

function printCi(result: ReviewResult): void {
    const score = result.report?.stats.score;
    const scoreStr = score !== undefined ? ` (${score}/100)` : '';
    const note = scoreNote(score, true);
    if (result.findings.length === 0) {
        console.log(`${result.status === 'ERROR' ? 'ERROR' : 'PASS'}${scoreStr}`);
        const unchecked = (result.rules ?? []).filter(r => r.state === 'not-checked').length;
        if (unchecked) console.log(`  ${unchecked} must rule${unchecked === 1 ? '' : 's'} of the team not checked (rigour review lists ${unchecked === 1 ? 'it' : 'them'})`);
        if (note) console.log(`  ${note}`);
        return;
    }
    console.log(`FAIL: ${result.findings.length} violation(s) on changed lines${scoreStr}`);
    for (const f of result.findings) {
        console.log(`  - [${(f.severity || 'medium').toUpperCase()}] ${f.files?.[0] || ''}:${f.line ?? '?'} ${f.title}`);
    }
    if (note) console.log(`  ${note}`);
}

/** Without a model, point at the risky changed functions a person or their agent should still check. */
function hintReviewTask(cwd: string, diff: string, router: Parameters<typeof buildReviewTask>[2]): void {
    try {
        const pending = buildReviewTask(cwd, diff, router).items.length;
        if (pending) console.log(chalk.cyan(`  ${pending} risky changed function(s) to review before the PR: run \`rigour review-task\`.\n`));
    } catch {
        // The hint must never fail a review.
    }
}

/** Anonymous usage (opt-in; TELEMETRY.md): counts and gate names only, never files or messages. */
async function reportUsage(result: ReviewResult, isDeep: boolean, options: ReviewOptions, ms: number, cwd: string, config: Config): Promise<void> {
    const byGate = (findings: ReviewResult['findings']) => findings.reduce<Record<string, number>>((acc, f) => ({ ...acc, [f.id]: (acc[f.id] ?? 0) + 1 }), {});
    const deep = result.report?.stats.deep;
    await trackUsage('review_completed', {
        status: result.status,
        surface: options.githubSummary ? 'github' : options.ci ? 'ci' : options.json ? 'json' : 'terminal',
        changed_files: Object.keys(result.changedLines).length,
        findings_by_gate: byGate(result.findings),
        advisory_by_gate: byGate(result.advisory),
        dismissed_by_gate: result.dismissedByGate,
        context_findings: result.contextFindings.length,
        deep_tier: isDeep ? deep?.tier ?? 'unknown' : 'none',
        deep_routed: deep?.router?.routed,
        deep_tool_calls: deep?.tool_calls,
        deep_cost_bucket: costBucket(deep?.cost_usd),
        duration: durationBucket(ms),
    }, { version: process.env.RIGOUR_CLI_VERSION });
    // Once a day, what this repository's learning loop did goes with the day's counts (TELEMETRY.md).
    await flushDailyUsage({ daily: () => learningUsage(cwd, config) });
}

/** A deep run that did not happen overrides the changed-line verdict. */
function exitCodeFor(status: ReviewResult['status']): number {
    if (status === 'ERROR') return EXIT_INTERNAL_ERROR;
    return status === 'PASS' ? EXIT_PASS : EXIT_FAIL;
}

function fail(error: any, options: ReviewOptions): never {
    const usage = error instanceof UsageError || error instanceof GitDiffError;
    const kind = error?.name === 'ZodError' ? 'CONFIG_ERROR' : usage ? 'INPUT_ERROR' : 'INTERNAL_ERROR';
    if (options.json) {
        console.log(JSON.stringify(kind === 'CONFIG_ERROR' ? { error: kind, details: error.issues } : { error: kind, message: error.message }));
    } else if (kind === 'CONFIG_ERROR') {
        console.error(chalk.red('Invalid rigour.yml configuration:'));
        error.issues.forEach((issue: any) => console.error(chalk.red(`  • ${issue.path.join('.')}: ${issue.message}`)));
    } else {
        console.error(chalk.red(`${usage ? 'Error' : 'Internal error'}: ${error.message}`));
    }
    process.exit(kind === 'INTERNAL_ERROR' ? EXIT_INTERNAL_ERROR : EXIT_CONFIG_ERROR);
}
