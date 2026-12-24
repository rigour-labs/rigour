/**
 * rigour_review: the same review as `rigour review` (core reviewChange), so an
 * agent and CI get the same verdict for the same change.
 *
 * With no diff, the change is taken from git: uncommitted work (what the
 * agent just wrote, new files included), or the branch against `base`.
 */
import { ACROSS_ASK, acrossFor, acrossJson, acrossSays, acknowledgeReview, buildQualityReceipt, buildReviewTask, receiptReport, diffFromGit, readiness, readinessJson, recordFixLessons, storedReviewerResult, recordLessonsServed, recordReviewOutcome, reviewChange, toReviewFinding, type Config, type DiffSource, type QualityReceipt, type ReviewResult } from "@rigour-labs/core";
import { notifyProgress } from '../utils/notifications.js';

type ToolResult = { content: { type: string; text: string }[]; isError?: boolean };

export interface ReviewArgs {
    diff?: string;
    base?: string;
    files?: string[];
    /** "agent": also return the risky changed functions for the calling agent to review itself. */
    mode?: 'gates' | 'agent';
}

export interface ReviewAckArgs {
    file: string;
    function: string;
    verdict: string;
    note: string;
}

/** What is known about each changed function before a model looks; never fails the review. */
function qualityReceipt(config: Config, cwd: string, diff: string): QualityReceipt | null {
    try {
        return buildQualityReceipt(cwd, diff, { policy: config.gates.deep?.router, lessonMode: config.gates.deep?.review_lessons });
    } catch {
        return null;
    }
}

/**
 * Technically and product ready, and the coverage table, as `rigour review --json` gives them. The tool runs no model
 * reviewer and reads no description: a branch review (`base`, nothing uncommitted) takes the rows from the verdict
 * stored for this commit, if any, and what nothing verified is listed as not verified, never as a pass.
 */
async function readinessReport(cwd: string, args: ReviewArgs, result: ReviewResult, receipt: QualityReceipt | null) {
    const branch = args.diff || args.files?.length ? undefined : args.base;
    return readinessJson(readiness({ review: result, reviewer: await storedReviewerResult(cwd, branch), receipt, reviewerAsked: false }));
}

export async function handleReview(config: Config, cwd: string, args: ReviewArgs): Promise<ToolResult> {
    notifyProgress("info", args.diff ? "Reviewing the provided diff..." : `Reviewing ${args.base ? `this branch against ${args.base}` : "uncommitted changes"}...`);
    try {
        const source: DiffSource = args.base ? { mode: 'base', base: args.base } : { mode: 'working' };
        const diff = args.diff ?? diffFromGit(cwd, source);
        const result = await reviewChange({ cwd, config, diff, source: args.diff === undefined ? source : undefined,
            diffIsFromGit: args.diff === undefined, files: args.files });
        const task = args.mode === 'agent' ? buildReviewTask(cwd, diff, config.gates.deep?.router, config.gates.deep?.review_lessons, config.gates.deep?.repo_rules) : undefined;
        const capture = recordReviewOutcome(cwd, result.findings, Object.keys(result.changedLines), 'review');
        if (task) recordLessonsServed(cwd, 'review', task.lessons.map(l => l.text));
        await recordFixLessons(cwd, capture.fixes).catch(() => undefined); // learning never fails a review
        const across = args.diff !== undefined || args.files?.length ? undefined : await acrossFor(config, { cwd, diff, github: true, ...(args.base ? { base: args.base } : {}) });
        const stats = result.report?.stats;
        const receipt = qualityReceipt(config, cwd, diff);
        return text({
            status: result.status,
            ...(result.testChanges ? { test_changes: result.testChanges } : {}),
            readiness: await readinessReport(cwd, args, result, receipt),
            score: stats?.score ?? 100,
            ai_health_score: stats?.ai_health_score,
            structural_score: stats?.structural_score,
            changed_files: Object.keys(result.changedLines).length,
            failures: result.findings.map(toReviewFinding),
            file_findings: result.fileFindings.map(toReviewFinding),
            context_findings: result.contextFindings.map(toReviewFinding),
            // What each must rule of the team rests on; "agent-says" is the agent's own word, and "not-checked" is just that.
            ...(result.rules?.length ? { rules: result.rules } : {}),
            // Names this change shares with the owner's other repositories: advice, never part of the status.
            ...(acrossSays(across) ? { other_repositories: { ...acrossJson(across), ask: ACROSS_ASK } } : {}),
            advisory_count: result.advisory.length,
            muted_count: result.muted,
            excluded_outside_changed_lines: result.excludedOutsideChangedLines,
            preexisting_not_reported: result.preexisting,
            unlocated_failures: result.unlocated,
            gate_errors: result.gateErrors,
            ...(result.typedError ? { typed_error: result.typedError } : {}),
            ...(result.typedNotRun ? { typed_not_run: result.typedNotRun } : {}),
            ...(result.typedNotJudged ? { typed_not_judged: result.typedNotJudged } : {}),
            ...(receipt ? { quality_receipt: receiptReport(receipt) } : {}),
            ...(task ? { review_task: { items: task.items, already_reviewed: task.alreadyReviewed, team_lessons: task.lessons, repo_rules: task.rules, instructions: task.instructions } } : {}),
            next_step: nextStep(result.findings.length, task?.items.length ?? 0, (result.rules ?? []).filter(r => r.state === 'not-checked').length),
        });
    } catch (error) {
        return { ...text({ error: error instanceof Error ? error.message : String(error) }), isError: true };
    }
}

/** rigour_review_ack: record that a review-task function was checked (verdict and what was checked). */
export function handleReviewAck(cwd: string, args: ReviewAckArgs): ToolResult {
    const result = acknowledgeReview(cwd, { ...args, reviewer: 'agent' });
    if (!result.ok) return { ...text({ error: result.error }), isError: true };
    return text({ recorded: { file: result.entry.file, function: result.entry.function, verdict: result.entry.verdict } });
}

function nextStep(findings: number, unreviewed: number, rules: number): string {
    if (findings) return "Fix each failure at its file:line (see suggestion), then call rigour_review again.";
    if (unreviewed) return "Review each review_task item (read its callers and callees, answer its questions), fix real defects, then call rigour_review_ack for it.";
    if (rules) return "Read the change against each rule whose state is not-checked, fix what breaks one, then answer it: rigour rules answer <id> --verdict kept|broken|not-applicable --quote \"<a line of your change>\" --note \"<what you checked>\".";
    return "No findings on changed lines.";
}

function text(value: unknown): ToolResult {
    return { content: [{ type: "text", text: JSON.stringify(value) }] };
}
