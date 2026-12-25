/**
 * reviewChange: the one review engine behind `rigour review`, the MCP
 * `rigour_review` tool and the GitHub integration.
 *
 * Runs the configured gates on the files a change touches and keeps what
 * belongs to the change (see changed-lines.ts). A deep run that was asked for
 * but could not analyze anything makes the result ERROR, never a clean PASS,
 * and so does a proven gate that crashed (a heuristic one is only listed).
 */
import { spawnSync } from 'child_process';
import micromatch from 'micromatch';
import { GateRunner, gateOf } from '../gates/runner.js';
import type { Config, DeepOptions, Failure, Report } from '../types/index.js';
import { changedLinesByFile, parseDiff, removedByFile } from '../utils/diff.js';
import { normalizeScopePatterns } from '../utils/scope.js';
import { diffInScope } from './scoped-diff.js';
import { deepAnalysisError } from '../utils/deep-status.js';
import { splitByChangedLines } from './changed-lines.js';
import { changedFunctionSpans } from './changed-function-spans.js';
import { isGeneratedFile, withoutGenerated } from './generated-files.js';
import { findingKey, findingKeys, isProven, legacyFindingKey, mustFix, quietSplit, shownSeverity, upgradeDismissals } from './quiet.js';
import { identifyFindings } from './finding-identity.js';
import { checkId, rememberReported } from './check-outcomes.js';
import { diffFromGit, type DiffSource } from './git-diff.js';
import { diffTestFailures, diffTestsRefusal, withDiffTestCertainty } from './diff-test-findings.js';
import { migrationOrderFailures } from './migration-order.js';
import { compiledChecksOn } from '../review-learning/compiled-lessons.js';
import { settledChecks, type CoveredLesson } from './settled-checks.js';
import { orphanFileFailures } from './orphan-files.js';
import { unusedExportFailures } from './unused-exports.js';
import { queryPatternFailures } from './query-patterns.js';
import { optionalParamFailures } from './optional-params.js';
import { duplicateFunctionFailures } from './duplicate-functions.js';
import { repositoryCopyFailures } from './repository-copies.js';
import { TYPED_CHECKS, type Redundancy } from './typed/redundancy.js';
import { boundedTypedChecks } from './typed/bounded.js';
import { loopCopyFailures } from './loop-copies.js';
import { partialFixFailures } from './partial-fixes.js';
import { partialWiringFailures } from './partial-wiring.js';
import { isControlFile } from './trusted-state.js';
import { baseCommit, baseFindings, splitIntroduced } from './baseline.js';
import { isOffline } from '../utils/offline.js';
import type { ConfigBase } from './config-at-base.js';
import { fileSizeFailures } from './file-size.js';
import { isCi } from './reviewer/run-code.js';
import { blockingByCheck, checksOf } from './blocking-checks.js';
import { checkRules, needsRuleCheck, reviewRules, droppedRules, type RuleStatus } from '../rules/rule-check.js';
import { goalFailures, hasCheckableGoal, parseGoal, type Goal } from '../goal/goal.js';
import { inapplicableInChange } from '../gates/write-contract/unjudged.js';

import { compareTestDefinitions, testChangeSeverity, testChangeTitle, type TestComparison } from './verification-integrity.js';

export interface ReviewInput {
    cwd: string;
    config: Config;
    /** A unified diff; when omitted, it is taken from git (`source`). */
    diff?: string;
    /** The caller obtained the supplied diff from Git using source. */
    diffIsFromGit?: boolean;
    source?: DiffSource;
    /** Review exactly these files instead of the ones the diff touches. */
    files?: string[];
    /** Run changed functions before and after the change (needs deep, on the max or a cloud tier). */
    diffTests?: boolean;
    /** Cost of test-definition evidence is only needed by consumers that display or score advisory notes. */
    compareTests?: boolean;
    /** Deep analysis; `focusLines` and `removedLines` are filled from the diff. */
    deep?: Omit<DeepOptions, 'focusLines' | 'removedLines' | 'diff'>;
    /** Read dismissals and check outcomes at this commit (the base), not as the change left them. */
    trustedRef?: string;
    /**
     * false: keep nothing of this review in the person's own Rigour database (~/.rigour: scans, findings, pattern
     * strengths and their decay), nor in the checkout's `.rigour/reported-findings.json`. An independent review of
     * someone else's checkout is not the person's history; an untrusted one (a trustedRef, or CI) never records either.
     */
    record?: boolean;
    /** Run the typed checks (review/typed): the project's TypeScript program takes seconds, so at push, in `rigour review` and in a backtest, not at every stop. */
    typed?: boolean;
    /**
     * false: the checkout is not the person's own working copy (a replayed or detached worktree), so the typed checks
     * never load its `typescript` nor run its `svelte-kit`. A trustedRef or CI implies false whatever is passed.
     */
    projectCode?: boolean;
    /** The typed checks' time limit, in ms: shorter at push, where a person waits, than in a review or in CI (typed/bounded.ts). */
    typedTimeoutMs?: number;
    /** The pull request's description, when the goal check is on (switches.ts): the change is checked against the goal it declares. */
    goalDescription?: string;
}

export interface ReviewResult {
    testChanges?: TestComparison;
    status: 'PASS' | 'FAIL' | 'ERROR';
    findings: Failure[];
    fileFindings: Failure[];
    /** Deep findings elsewhere in a changed file: shown, never blocking. */
    contextFindings: Failure[];
    /** Heuristic findings on changed lines: returned on request, never deciding the verdict (quiet.ts). */
    advisory: Failure[];
    /** Advisory findings from checks this repository keeps dismissing: counted, not listed. */
    muted: number;
    /** Findings a person dismissed as not a bug, and the gates they came from. */
    dismissed: number;
    dismissedByGate: Record<string, number>;
    unlocated: number;
    excludedOutsideChangedLines: number;
    /** Findings the base already had: counted, not reported (baseline.ts). */
    preexisting: number;
    /** The same, by check. A check whose findings were all the base's reads PASS in the report's summary. */
    preexistingByCheck: Record<string, number>;
    /** By check, findings only on lines the change did not touch. A check whose findings were all such reads PASS in the report's summary. */
    outsideChangeByCheck: Record<string, number>;
    /** A diff given with no base whose change HEAD already holds (committed work): nothing was compared, so nothing was dropped as the base's. */
    baseUnknown?: boolean;
    changedLines: Record<string, Set<number>>;
    report: Report | null;
    deepError?: string;
    /** Gates that crashed instead of running; a proven one makes the result ERROR. */
    gateErrors: string[];
    /** The checks that judged this change, as the summary names them: a finding of any other that is missing is not gone. */
    checksRun?: string[];
    /** Which checks each blocking finding came from, by its key. */
    findingChecks?: Record<string, string[]>;
    /** rigour.yml or .rigour/ files this change edits: they steer the review, so they are called out. */
    controlFilesChanged: string[];
    /** Candidates for the reviewer to confirm (a nested scan, a property that only leaves through serialisation), from the typed checks. */
    hints: string[];
    /** Why the typed checks could not run on a TypeScript project (`gateErrors` then names `typed-checks-unavailable`). */
    typedError?: string;
    /** Why the typed checks were not run: building the program needs the project's own code, which this run may not execute (`gateErrors` then names `typed-checks-unavailable`). */
    typedNotRun?: string;
    /** Why the typed checks were not judged (SKIP): the dependencies are not installed and this run may not install them. */
    typedNotJudged?: string;
    /** Why --diff-tests did not run: this run may not run the change's code (CI, an independent review). */
    diffTestsRefused?: string;
    /** The goal the description declared, when the goal check ran on one with something to check. */
    goal?: Goal;
    /**
     * The team's written rules that can stop work and apply to this change, and what is known of each: broken, no break
     * found by its words, what the agent that wrote the change says, or not checked (rules/rule-check.ts).
     */
    rules?: RuleStatus[];
    /** Must rules that say too little of where they apply to match them to this change: counted, never as checked. */
    rulesUnplaced?: number;
    /** Must rules the base has that this change took out or reworded (rules/rule-check.ts): said, for the person reviewing it. */
    rulesDropped?: Array<{ source: string; line?: number; text: string }>;
    /** The lessons the team's compiled checks covered on this change: a model reviewer is told so instead of the lesson. */
    covered: CoveredLesson[];
    /** Blocking findings by the check that produced them, as the summary names it (blocking-checks.ts). */
    blockingByCheck: Record<string, number>;
}

export interface ReviewFinding {
    id: string;
    gate: string;
    severity: string;
    provenance: string;
    message: string;
    file: string;
    line: number | null;
    /** For a finding inside a changed function but off the changed lines: the changed line to post it on. */
    anchor_line?: number;
    /** Stable across runs and edits elsewhere in the file: `rigour dismiss <key>` silences this finding for good. */
    key: string;
    /** The key this finding had before keys left out lines and counts, when it differs: a dismissal or comment made with it still matches. */
    legacy_key?: string;
    suggestion?: string;
    /** How sure the rule is the defect exists, when it says: only `proven` blocks (quiet.ts mustFix). */
    certainty?: 'proven' | 'likely' | 'possible';
}

export async function reviewChange(input: ReviewInput): Promise<ReviewResult> {
    const scopes = input.files?.length ? await normalizeScopePatterns(input.cwd, input.files) : undefined;
    // --files narrows the change itself: another file's lines are not reviewed, counted or reported.
    const whole = input.diff ?? diffFromGit(input.cwd, input.source);
    const diff = scopes ? diffInScope(whole, scopes) : whole;
    // What steers Rigour (its config, hooks) and which file names exist are about the whole change, whatever --files reviews.
    const changedLines = withoutGenerated(input.cwd, parseDiff(diff));
    const targets = input.files?.length ? input.files : Object.keys(changedLines);
    const renameBase = input.diff === undefined || input.diffIsFromGit ? () => baseCommit(input.cwd, input.source ?? { mode: 'working' }) : undefined;
    const testChanges = input.compareTests !== false && input.config.gates.verification_integrity.enabled ? compareTestDefinitions(input.cwd, diff, scopes, input.config.ignore, renameBase) : undefined;
    if (targets.length === 0 && !testChanges) {
        return { status: 'PASS', findings: [], fileFindings: [], contextFindings: [], advisory: [], muted: 0, dismissed: 0, dismissedByGate: {}, unlocated: 0, excludedOutsideChangedLines: 0, preexisting: 0, preexistingByCheck: {}, outsideChangeByCheck: {}, changedLines, report: null, gateErrors: [], controlFilesChanged: controlFiles(whole), hints: [], covered: [], blockingByCheck: {} };
    }
    // The team's compiled checks run before the deep review, so it is told what they found and which lessons they covered.
    const compiled = compiledChecksOn(input.cwd, changedLines, input.config);
    const deep = input.deep ? { ...input.deep, focusLines: changedLinesByFile(changedLines), removedLines: removedByFile(diff), diff, settled: settledChecks(compiled.failures), covered: compiled.covered } : undefined;
    // An independent or CI review: the checkout is the change's own, not trusted (GateContext.untrusted).
    const untrusted = !!input.trustedRef || isCi(undefined);
    // The team's `commands:` run at push (toolchain.ts), where a failure blocks; here they would only cost time.
    // Offline, an address from this checkout's rigour.yml is checked against the base's (config-at-base.ts); not needed
    // when the config itself was read at a trusted ref. A base was asked for with --base or --since, and always in CI:
    // there one that cannot be found refuses the address. A local review of uncommitted changes compares with HEAD.
    const configBase = isOffline() && !input.trustedRef ? offlineConfigBase(input) : undefined;
    const report: Report = targets.length === 0 ? { status: 'PASS', summary: {}, failures: [], stats: { duration_ms: 0 } } : await new GateRunner({ ...input.config, commands: {} }).run(input.cwd, scopes ?? await normalizeScopePatterns(input.cwd, targets), deep, { ...(input.trustedRef ? { trustedRef: input.trustedRef } : {}), untrusted, ...(configBase ? { configBase } : {}), record: input.record !== false && !untrusted, markNotes: false });
    const { preexisting, byCheck: preexistingByCheck = {}, baseUnknown } = await dropPreexisting(input, report, targets);
    // What a check could not judge counts against the change only where the change touched it.
    const inChange = inapplicableInChange(report.inapplicable, report.unjudged, changedLines);
    report.unjudged = inChange.unjudged;
    report.inapplicable = inChange.inapplicable;
    const goal = input.goalDescription !== undefined ? parseGoal(input.goalDescription, fileNames(input.cwd, whole)) : undefined;
    // The change's own test runner never runs in CI or an independent review, as run_code does not (reviewer/run-code.ts).
    const diffTestsRefused = input.diffTests && deep ? diffTestsRefusal({ ci: isCi(undefined), independent: !!input.trustedRef }) : undefined;
    if (diffTestsRefused) report.summary['diff-tests'] = 'SKIP';
    else if (input.diffTests && deep) report.failures.push(...withDiffTestCertainty(await diffTestFailures(input.cwd, input.source, deep), !!goal?.invariants.length));
    // The review's own checks, each recorded in the summary beside the gates, so a report says everything that ran.
    const owner = new Map<Failure, string>();
    const reviewCheck = (id: string, key: keyof Config['gates'], failures: Failure[]) => {
        for (const f of failures) owner.set(f, id);
        const enabled = (input.config.gates[key] as { enabled?: boolean } | undefined)?.enabled;
        report.summary[id] = !enabled ? 'SKIP' : failures.length ? 'FAIL' : 'PASS';
        report.failures.push(...failures);
    };
    reviewCheck('migration-order', 'migration_order', migrationOrderFailures(input.cwd, diff, input.source, input.config));
    reviewCheck('unused-exports', 'unused_exports', unusedExportFailures(input.cwd, diff, input.config));
    reviewCheck('orphan-files', 'orphan_files', orphanFileFailures(input.cwd, diff, input.config));
    reviewCheck('compiled-lessons', 'compiled_lessons', compiled.failures);
    // Checks learned from one team's review history: good lessons, not facts about any repository. Likely, shown, never
    // a block, unless the team opts in with the check's `block` (then proven).
    const optIn = (failures: Failure[], block: boolean | undefined): Failure[] => failures.map(f => ({ ...f, certainty: block ? 'proven' : 'likely' }));
    reviewCheck('query-patterns', 'query_patterns', optIn(queryPatternFailures(input.cwd, changedLines, input.config), input.config.gates.query_patterns?.block));
    reviewCheck('optional-params', 'optional_params', optionalParamFailures(input.cwd, changedLines, input.config));
    const copies = duplicateFunctionFailures(input.cwd, changedLines, input.config);
    copies.push(...await repositoryCopyFailures(input.cwd, { changedLines, diff: whole }, input.config, copies));
    reviewCheck('duplicate-functions', 'duplicate_functions', optIn(copies, input.config.gates.duplicate_functions?.block));
    reviewCheck('change-sweep', 'change_sweep', optIn([
        ...loopCopyFailures(input.cwd, changedLines, input.config),
        ...partialFixFailures(input.cwd, changedLines, input.config),
        ...partialWiringFailures(input.cwd, changedLines, input.config),
    ], input.config.gates.change_sweep?.block));
    // A file this change took over the size limit: a note, or a block with gates.file_size.block (file-size.ts).
    report.failures.push(...fileSizeFailures(input.cwd, changedLines, baseCommit(input.cwd, input.source ?? (input.diff ? undefined : { mode: 'working' })), input.config));
    // An independent review or one in CI never runs the checkout's own typescript or svelte-kit (typed/program.ts).
    const projectCode = input.projectCode !== false && !input.trustedRef && !isCi(undefined);
    // In a process of their own, within a memory and a time limit: past either, never a crashed review. Locally the typed
    // checks are then not judged; in an independent or CI review, which enforces, they could not run (a gate error).
    const typedRun = { untrusted, ...(input.typedTimeoutMs ? { limits: { timeoutMs: input.typedTimeoutMs } } : {}) };
    const typed: Redundancy = input.typed ? boundedTypedChecks(input.cwd, changedLines, input.config, { projectCode }, typedRun) : { failures: [], hints: [] };
    // A check that could not run is a crashed gate, never a pass. Not run because this run may not execute the project's
    // code (an independent or CI review) is the same: the change must not turn a block into a pass by needing that code.
    if (typed.error || typed.notRun) report.summary[TYPED_CHECKS] = 'ERROR';
    // Not judged for want of the dependencies an enforcing review never installs: shown as not verified, never a pass.
    else if (typed.notJudged) report.summary.redundancy = 'SKIP';
    else if (input.typed) reviewCheck('redundancy', 'redundancy', typed.failures);
    const split = splitByChangedLines(report.failures, changedLines, deep ? changedFunctionSpans(input.cwd, changedLines) : {}, removedByFile(diff));
    const outside = new Set(split.outsideFindings);
    const outsideChangeByCheck = passChecksOnlyLeftOut(report, split.outsideFindings, report.failures.filter(f => !outside.has(f)));
    const deepError = deepAnalysisError(report);
    // The goal's findings are about the change as a whole (a file it should not touch, an item it never did), not a line, so they skip the changed-line split.
    const checkedGoal = goal && hasCheckableGoal(goal) ? goal : undefined;
    const goalFindings = checkedGoal ? goalFailures(checkedGoal, changedLines, diff, file => isGeneratedFile(input.cwd, file), whole) : [];
    for (const f of goalFindings) owner.set(f, 'goal');
    if (checkedGoal) report.summary.goal = goalFindings.length ? 'FAIL' : 'PASS';
    // What each finding is apart from its line, before anything is keyed on it (finding-identity.ts).
    split.findings = identifyFindings(input.cwd, split.findings);
    split.fileFindings = identifyFindings(input.cwd, split.fileFindings);
    split.contextFindings = identifyFindings(input.cwd, split.contextFindings);
    const quiet = quietSplit(input.cwd, [...split.findings, ...identifyFindings(input.cwd, goalFindings)], input.config.review?.include_heuristics, input.trustedRef);
    // The team's written rules. A broken one is accepted by a person's override (rules/rule-overrides.ts), not by a dismissal, which an agent can record.
    // Backtests and background reviews already run their own judge.
    const check = input.projectCode === false ? checkRules : reviewRules;
    const removed = input.trustedRef || input.config.gates.team_rules?.enabled === false ? []
        : droppedRules(input.cwd, whole, input.source?.mode === 'since' ? input.source.commit : undefined);
    const rules = await check({
        cwd: input.cwd, config: input.config, diff,
        files: notIgnored(Object.keys(changedLines), input.config.ignore),
        trustedRef: input.trustedRef, covered: compiled.covered, own: input.record !== false && !untrusted,
    }, removed);
    const dropped = removed.map(({ source, line, text }) => ({ source, line, text }));
    for (const f of rules.failures) owner.set(f, 'team-rules');
    const rulesWord = rulesSummary(rules.rules, rules.failures);
    if (rulesWord) report.summary['team-rules'] = rulesWord;
    if (testChanges) {
        let mutedTestChanges = 0;
        const notes: Failure[] = testChanges.changes.map(change => {
            const at = (change.after ?? change.before)!;
            const suite = (JSON.parse(at.group) as string[]).map(name => JSON.stringify(name)).join(' > ');
            const declaration = suite ? suite + ' > ' + at.declaration : at.declaration;
            return { id: 'verification-integrity', title: testChangeTitle(change),
                details: change.kind + ' ' + change.change + ': ' + declaration, files: [at.file], line: at.line,
                provenance: 'traditional', severity: testChangeSeverity(change) };
        });
        if (notes.length) {
            const visible = quietSplit(input.cwd, notes, false, input.trustedRef);
            const kept = new Set(visible.advisory);
            testChanges.changes = testChanges.changes.filter((_, i) => kept.has(notes[i]));
            quiet.advisory.push(...visible.advisory);
            mutedTestChanges = visible.muted;
            quiet.muted += mutedTestChanges;
            quiet.dismissed += visible.dismissed;
            Object.assign(quiet.dismissedByGate, visible.dismissedByGate);
            quiet.legacyDismissals.push(...visible.legacyDismissals);
        }
        for (const file of testChanges.files) changedLines[file] ??= new Set();
        report.summary['verification-integrity'] = testChanges.changes.length || mutedTestChanges ? 'NOTE' : testChanges.incomplete.length ? 'SKIP' : 'PASS';
    }
    // What this checkout's reviews reported, for its own dismissals: never written into a checkout a review keeps nothing of.
    // A key from before keys left out lines (a pull request comment posted then) is remembered too, so it can be dismissed.
    if (input.record !== false && !untrusted) {
        rememberReported(input.cwd, [...quiet.speaking, ...quiet.advisory].flatMap(f => findingKeys(f).map(key => ({ key, check: checkId(f) }))));
        // A dismissal recorded with a finding's legacy key is carried over to its key now, before code above it moves.
        if (!input.trustedRef) upgradeDismissals(input.cwd, quiet.legacyDismissals);
    }
    const gateErrors = crashedGates(report);
    quiet.speaking.push(...rules.failures.filter(mustFix));
    quiet.advisory.push(...rules.failures.filter(f => !mustFix(f)));
    const checks = checksOf([...report.failures, ...goalFindings, ...rules.failures], owner);
    // A crashed gate the team made blocking, in an untrusted review, is a block the change may have caused: never a pass.
    const unchecked = rules.unplaced > 0 || rules.rules.some(needsRuleCheck);
    const provenCrashed = gateErrors.some(id => isProven({ id } as Failure) || (untrusted && blocks(input.config, id)));
    return {
        status: deepError || provenCrashed ? 'ERROR' : quiet.speaking.length > 0 ? 'FAIL' : unchecked ? 'ERROR' : 'PASS',
        ...(testChanges ? { testChanges } : {}),
        rules: rules.rules,
        ...(rules.unplaced ? { rulesUnplaced: rules.unplaced } : {}),
        ...(dropped.length ? { rulesDropped: dropped } : {}),
        findings: quiet.speaking,
        advisory: quiet.advisory,
        muted: quiet.muted,
        dismissed: quiet.dismissed,
        dismissedByGate: quiet.dismissedByGate,
        fileFindings: split.fileFindings,
        contextFindings: split.contextFindings,
        unlocated: split.unlocated,
        excludedOutsideChangedLines: split.outside,
        preexisting,
        preexistingByCheck,
        outsideChangeByCheck,
        ...(baseUnknown ? { baseUnknown } : {}),
        changedLines,
        report,
        gateErrors,
        controlFilesChanged: controlFiles(whole),
        hints: typed.hints,
        covered: compiled.covered,
        blockingByCheck: blockingByCheck(quiet.speaking, checks),
        findingChecks: Object.fromEntries(quiet.speaking.map(f => [findingKey(f), checks(f)])),
        checksRun: Object.entries(report.summary).filter(([id, status]) => JUDGED.has(status) && !(id === 'redundancy' && typed.skipped)).map(([id]) => id),
        ...(deepError ? { deepError } : {}),
        ...(typed.error ? { typedError: typed.error } : {}),
        ...(typed.notRun ? { typedNotRun: typed.notRun } : {}),
        ...(typed.notJudged ? { typedNotJudged: typed.notJudged } : {}),
        ...(diffTestsRefused ? { diffTestsRefused } : {}),
        ...(checkedGoal ? { goal: checkedGoal } : {}),
    };
}

/** The changed files `ignore` in rigour.yml does not leave out. */
function notIgnored(files: string[], ignore: string[] | undefined): string[] {
    return ignore?.length ? files.filter(file => !micromatch.isMatch(file, ignore, { dot: true })) : files;
}

/** The written rules' word in the summary: PASS only when each that applies was read by its words. Without one, the coverage table says what each rests on. */
function rulesSummary(rules: RuleStatus[], failures: Failure[]): 'PASS' | 'FAIL' | 'NOTE' | undefined {
    if (failures.some(mustFix)) return 'FAIL';
    if (failures.length) return 'NOTE';
    return rules.length && rules.every(r => r.state === 'no-break-found' || r.state === 'reviewer-checked') ? 'PASS' : undefined;
}

/**
 * A check whose findings were all left out of this change's verdict (what the base already had, or lines the change
 * did not touch) passes for it: its summary reads PASS, and the count, by check, says what it left out. A check with
 * any finding still in play keeps FAIL.
 */
function passChecksOnlyLeftOut(report: Report, leftOut: Failure[], kept: Failure[]): Record<string, number> {
    const byCheck: Record<string, number> = {};
    const check = (f: Failure) => gateOf(f) ?? f.id;
    for (const f of leftOut) byCheck[check(f)] = (byCheck[check(f)] ?? 0) + 1;
    const remaining = new Set(kept.map(check));
    for (const id of Object.keys(byCheck)) if ((report.summary[id] === 'FAIL' || report.summary[id] === 'NOTE') && !remaining.has(id)) report.summary[id] = 'PASS';
    return byCheck;
}

/**
 * Drop the rules' findings the base already had; returns how many. Model findings stay: the model reviews only the change.
 * A diff given with no `--base` is compared with HEAD, which is right for uncommitted work. When HEAD already holds the
 * change (a diff of committed work), HEAD is no base: every finding would look like the base's, so none is dropped and
 * `baseUnknown` says why.
 */
async function dropPreexisting(input: ReviewInput, report: Report, targets: string[]): Promise<{ preexisting: number; byCheck?: Record<string, number>; baseUnknown?: boolean }> {
    if (input.config.review?.show_preexisting) return { preexisting: 0 };
    if (input.diff !== undefined && input.source?.mode !== 'base' && input.source?.mode !== 'since' && headHolds(input.cwd, input.diff)) return { preexisting: 0, baseUnknown: true };
    const commit = baseCommit(input.cwd, input.source ?? (input.diff ? undefined : { mode: 'working' }));
    const rules = report.failures.filter(f => f.provenance !== 'deep-analysis');
    if (!commit || rules.length === 0) return { preexisting: 0 };
    try {
        const { preexisting } = splitIntroduced(rules, await baseFindings(input.cwd, input.config, commit, targets));
        const old = new Set(preexisting);
        report.failures = report.failures.filter(f => !old.has(f));
        return { preexisting: old.size, byCheck: passChecksOnlyLeftOut(report, preexisting, report.failures) };
    } catch {
        return { preexisting: 0 }; // the comparison is a courtesy; it never fails a review
    }
}

/** Whether HEAD already has a file as the diff leaves it (its `index <before>..<after>` blob), read in one `git ls-tree`. */
function headHolds(cwd: string, diff: string): boolean {
    const after = new Map<string, string>();
    for (const m of diff.matchAll(/^diff --git a\/.+? b\/(.+)\n(?:(?!diff --git ).*\n)*?index [0-9a-f]+\.\.([0-9a-f]+)/gm)) {
        if (!/^0+$/.test(m[2])) after.set(m[1], m[2]);
    }
    if (after.size === 0) return false;
    const tree = spawnSync('git', ['ls-tree', '-z', 'HEAD', '--', ...after.keys()], { cwd, encoding: 'utf8', timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });
    if (tree.status !== 0) return false;
    return tree.stdout.split('\0').some(line => {
        const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
        return !!m && !!after.get(m[2]) && m[1].startsWith(after.get(m[2])!);
    });
}

/** Every path the diff touches (including deletions, which parseDiff drops) that steers Rigour itself. */
function controlFiles(diff: string): string[] {
    const files = new Set<string>();
    for (const match of diff.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)) {
        for (const file of [match[1], match[2]]) if (isControlFile(file)) files.add(file);
    }
    return [...files].sort();
}

/** The team set this gate's `block: true` (`write-contract` is `gates.write_contract`). */
/**
 * The base this review compares rigour.yml with offline (config-at-base.ts): asked for only with a base or a commit
 * to review since, where one that is not found refuses the address. Uncommitted work is compared with HEAD when there
 * is one; CI by itself asks for no base.
 */
function offlineConfigBase(input: ReviewInput): ConfigBase | undefined {
    const source = input.source ?? { mode: 'working' as const };
    const ref = baseCommit(input.cwd, source);
    const asked = source.mode !== 'working';
    return asked || ref ? { ...(ref ? { ref } : {}) } : undefined;
}

function blocks(config: Config, id: string): boolean {
    const gate: unknown = (config.gates as Record<string, unknown>)[id.replace(/-/g, '_')];
    return typeof gate === 'object' && gate !== null && (gate as { block?: unknown }).block === true;
}

/** A summary's word for a check that looked at this change: not one that is off, was skipped or crashed. */
const JUDGED = new Set(['PASS', 'FAIL', 'NOTE']);

function crashedGates(report: Report): string[] {
    return Object.entries(report.summary).filter(([, status]) => status === 'ERROR').map(([id]) => id);
}

/** The JSON shape of a finding, shared by the CLI's --json and the MCP tool. */
export function toReviewFinding(failure: Failure): ReviewFinding {
    return {
        id: failure.id,
        gate: failure.title,
        severity: shownSeverity(failure),
        provenance: failure.provenance || 'traditional',
        message: failure.details,
        key: findingKey(failure),
        ...(legacyFindingKey(failure) !== findingKey(failure) ? { legacy_key: legacyFindingKey(failure) } : {}),
        file: failure.files?.[0] || '',
        line: failure.line ?? null,
        ...(failure.anchorLine !== undefined ? { anchor_line: failure.anchorLine } : {}),
        ...(failure.hint ? { suggestion: failure.hint } : {}),
        ...(failure.certainty ? { certainty: failure.certainty } : {}),
    };
}

/**
 * Whether a bare file name is one the repository has at any depth, or one the change touches (a deleted file too):
 * goal/goal.ts tells `package.json` from `res.json` by it. Undefined outside git. Read once per review.
 */
function fileNames(cwd: string, diff: string): ((name: string) => boolean) | undefined {
    const result = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd, encoding: 'utf8', timeout: 10_000, maxBuffer: 256 * 1024 * 1024 });
    if (result.status !== 0) return undefined;
    const touched = [...diff.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)].flatMap(m => [m[1], m[2]]);
    const names = new Set([...result.stdout.split('\0'), ...touched].filter(Boolean).map(file => file.slice(file.lastIndexOf('/') + 1)));
    return name => names.has(name);
}
