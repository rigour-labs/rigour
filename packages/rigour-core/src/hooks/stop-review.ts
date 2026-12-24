/**
 * The "before you say done" review: when an agent is about to stop, review the
 * whole branch against the commit it left main at (committed, uncommitted and new
 * files alike; on main itself, what the session changed since its baseline) and,
 * if it introduced serious findings, tell the agent what to fix instead of
 * letting it finish. A review with nothing to look at says so; it is never
 * reported as a clean pass.
 *
 * What blocks is what the review itself reports (review/quiet.ts `mustFix`: proven, critical, or
 * high and verified or from a security gate), plus on a branch a merge conflict with main or a
 * mention of a file the branch deleted (review/branch-checks.ts). The same rule decides the push
 * gate, so a stop, a review and a push never disagree about a finding. A high heuristic (a regex
 * that sees `fetch` without `.catch`) is not enough to hold an agent back; callers also cap the
 * number of attempts.
 */
import { createHash } from 'crypto';
import type { Config, Failure } from '../types/index.js';
import { ACROSS_ASK, acrossFor, acrossLines, needsLook } from '../across/across.js';
import { reviewChange, type ReviewResult } from '../review/review.js';
import { typedChecksReason } from '../review/typed/redundancy.js';
import { buildReviewTask, type ReviewTaskItem } from '../review/review-task.js';
import { diffFromGit, type DiffSource } from '../review/git-diff.js';
import { branchBase } from '../gates/logic-drift-git-base.js';
import { branchFailures } from '../review/branch-checks.js';
import { describeLesson, type LessonView } from '../review-learning/team-lessons.js';
import { ruleWhere, type RuleStatus } from '../rules/rule-check.js';
import { hookGoalDescription, recordGoal } from '../goal/hook.js';

export const STOP_MAX_ATTEMPTS = 3;
const MAX_LISTED = 8;
/** The most rules one stop asks about: the rest come once these are answered, never in a wall nobody answers with care. */
const MAX_RULES_ASKED = 5;

export interface StopDecision {
    block: boolean;
    /** What the agent is told when blocked; empty otherwise. */
    message: string;
    blocking: number;
    /** What held the agent: each blocking problem's check, title and file (findings, branch checks, checks that could not run). */
    held: Array<{ rule: string; title: string; file: string; detail?: string }>;
    /** Every finding on changed lines, and the files the review covered (for fix capture). */
    findings: Failure[];
    reviewedFiles: string[];
    /** What the review was measured against, e.g. `origin/main @ 1a2b3c4` or `uncommitted work`. */
    against: string;
    /** What this team learned that applies to the change (verified lessons; rules when `gates.deep.repo_rules` is on), keyed for asking once. */
    guidance: TeamGuidance[];
    /** A written rule is broken or was asked about and not answered: the same work is held again (up to the attempt cap), not let through as already seen. */
    rulesOpen: boolean;
    /** Names of the change another repository still uses, or that found no other end (across/across.ts): advice, told once. */
    across?: { keys: string[]; tell: (keys: string[]) => string };
}

export interface TeamGuidance { key: string; text: string }

/** The branch since it left main; on main, what the session changed since its baseline (session-state.ts). */
function stopSource(cwd: string, sessionBaseline?: string): { source: DiffSource; against: string } {
    const branch = branchBase(cwd);
    if (branch && !branch.onMain) {
        return { source: { mode: 'since', commit: branch.base }, against: `${branch.mainRef.replace(/^refs\/(remotes\/|heads\/)/, '')} @ ${branch.base.slice(0, 7)}` };
    }
    return sessionBaseline
        ? { source: { mode: 'since', commit: sessionBaseline }, against: `this session's start @ ${sessionBaseline.slice(0, 7)}` }
        : { source: { mode: 'working' }, against: 'uncommitted work' };
}

/** The diff a stop is judged on, with no judgement of it. */
export const changeSoFar = (cwd: string, sessionBaseline?: string): string => diffFromGit(cwd, stopSource(cwd, sessionBaseline).source);

/** The agent's change judged by the rule that holds it: what blocks it, the review behind that, and what it was read against. */
export interface ChangeReview {
    result: ReviewResult;
    /** What stops the agent: findings to fix on the change, branch checks, and checks that could not run. */
    blocking: Failure[];
    against: string;
    diff: string;
    goalDescription?: string;
}

/**
 * The agent's change as the stop hook and the push gate judge it: the branch against main, else the session's start,
 * else uncommitted work. The fix packet and rigour_check read the same, so the agent is told exactly what holds it.
 */
export async function changeReview(cwd: string, config: Config, sessionBaseline?: string): Promise<ChangeReview> {
    const { source, against } = stopSource(cwd, sessionBaseline);
    const diff = diffFromGit(cwd, source);
    const goalDescription = await hookGoalDescription(cwd, config);
    const result = await reviewChange({ cwd, config, compareTests: false, diff, source, ...(goalDescription !== undefined ? { goalDescription } : {}) });
    const branch = branchBase(cwd);
    const whole = branch && !branch.onMain ? branchFailures(cwd, branch.base, branch.mainRef, config) : [];
    // A check that could not run is never a pass; the attempt cap keeps a broken environment from looping forever.
    const crashed: Failure[] = result.status === 'ERROR'
        ? result.gateErrors.map(id => ({ id, title: 'A check could not run', details: (id === 'typed-checks-unavailable' && typedChecksReason(result)) || `${id} crashed instead of running`, severity: 'high', files: [], hint: 'Fix the environment (dependencies, generated config), then try again.' }))
        : [];
    return { result, blocking: [...result.findings, ...whole, ...crashed], against, diff, ...(goalDescription !== undefined ? { goalDescription } : {}) };
}

/** `sessionBaseline`: the commit the session started from, used on main (session-state.ts). */
export async function stopReview(cwd: string, config: Config, attempt: number, sessionBaseline?: string): Promise<StopDecision> {
    const { result, blocking, against, diff, goalDescription } = await changeReview(cwd, config, sessionBaseline);
    recordGoal(cwd, 'stop', goalDescription, result);
    // Local checkouts only: GitHub's search limit would hold up every finish.
    const across = await acrossAtStop(cwd, config, diff, sessionBaseline);
    const task = buildReviewTask(cwd, diff, config.gates.deep?.router, config.gates.deep?.review_lessons, config.gates.deep?.repo_rules ?? false);
    const unreviewed = config.hooks?.require_review_ack ? task.items : [];
    const unanswered = config.gates.team_rules?.ask_agent === false ? [] : (result.rules ?? []).filter(r => r.state === 'not-checked');
    const settled = new Set((result.rules ?? []).map(r => r.text));
    const reviewed = {
        findings: result.findings, reviewedFiles: Object.keys(result.changedLines), against,
        // A rule checked or asked about below is not put to the agent a second time as guidance.
        // A habit was told before the code was written; it holds nobody up at the end.
        guidance: teamGuidance({ lessons: task.lessons.filter(l => !l.habit), rules: task.rules.filter(r => !settled.has(r.text)) }),
        ...(across ? { across } : {}),
        rulesOpen: unanswered.length > 0 || (result.rules ?? []).some(r => r.stops && r.state === 'broken'),
    };
    if (blocking.length === 0 && unreviewed.length === 0 && unanswered.length === 0) return { block: false, message: '', blocking: 0, held: [], ...reviewed };
    const message = [
        ...(blocking.length ? [stopMessage(blocking, attempt)] : []),
        ...(unreviewed.length ? [reviewAckMessage(unreviewed, attempt)] : []),
        ...(unanswered.length ? [rulesMessage(unanswered, attempt)] : []),
    ].join('\n\n');
    return { block: true, message, blocking: blocking.length + unreviewed.length + Math.min(unanswered.length, MAX_RULES_ASKED), held: blocking.map(heldProblem), ...reviewed };
}

async function acrossAtStop(cwd: string, config: Config, diff: string, sessionBaseline?: string): Promise<StopDecision['across']> {
    const { source } = stopSource(cwd, sessionBaseline);
    const found = await acrossFor(config, { cwd, diff, hook: true, ...(source.mode === 'since' ? { base: source.commit } : {}) });
    const names = found?.names.filter(needsLook) ?? [];
    if (!found || !names.length) return undefined;
    const key = (n: { kind: string; name: string }) => createHash('sha256').update(`across\u0000${n.kind}\u0000${n.name}`).digest('hex').slice(0, 12);
    return {
        keys: names.map(key),
        tell: keys => ['Rigour: this change reaches other repositories.', ...acrossLines(found, names.filter(n => keys.includes(key(n)))), ACROSS_ASK].join('\n'),
    };
}

/** A blocking problem as Studio names it: its check, title and file, and the line of its details that says what is wrong. */
function heldProblem(f: Failure): { rule: string; title: string; file: string; detail?: string } {
    // A check's details often open with a header ("Hallucinated imports in a.ts:") and then the specifics, one per line.
    const lines = (f.details ?? '').split('\n').map(l => l.trim()).filter(Boolean);
    const specific = lines.length > 1 ? lines[1] : lines[0];
    const detail = specific && specific !== f.title ? (specific.length > 160 ? `${specific.slice(0, 157)}...` : specific) : undefined;
    return { rule: f.id, title: f.title, file: f.files?.[0] ?? '', ...(detail ? { detail } : {}) };
}

/** Each lesson and rule once, keyed by its text so the same one is never asked twice in a session. */
function teamGuidance(task: { lessons: LessonView[]; rules: Array<{ source: string; text: string }> }): TeamGuidance[] {
    const key = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12);
    return [
        ...task.lessons.map(l => ({ key: key(`lesson\u0000${l.file}\u0000${l.text}`), text: describeLesson(l) })),
        ...task.rules.map(r => ({ key: key(`rule\u0000${r.source}\u0000${r.text}`), text: `${r.source}: ${r.text}` })),
    ];
}

/** Asked once per new lesson or rule: the senior's question at the end of the task, never a loop. */
export function teamMessage(guidance: TeamGuidance[]): string {
    return [
        'Before you finish, check this change against what this team learned on earlier work that applies to it.',
        'If the change repeats one, fix it; if none applies, say so in one line and finish:',
        ...guidance.slice(0, MAX_LISTED).map(g => `- ${g.text}`),
    ].join('\n');
}

/** What the agent is asked about rules only a reader of the change can judge: its answer needs a line to show for it, and stays its own word. */
function rulesMessage(rules: RuleStatus[], attempt: number): string {
    const asked = rules.slice(0, MAX_RULES_ASKED);
    const more = rules.length - asked.length;
    return [
        `${asked.length} rule${asked.length === 1 ? '' : 's'} your team wrote as must appl${asked.length === 1 ? 'ies' : 'y'} to this change, and nothing has checked ${asked.length === 1 ? 'it' : 'them'} (attempt ${attempt} of ${STOP_MAX_ATTEMPTS}). Read your change against each:`,
        ...asked.map(r => `- [${r.id}] ${ruleWhere(r)}${narrowedTo(r)}: ${r.text}\n  Your change: ${r.files.slice(0, 4).join(', ')}${r.files.length > 4 ? ` and ${r.files.length - 4} more` : ''}`),
        'If your change breaks one, fix it. Then answer each: rigour rules answer <id> --verdict kept|broken|not-applicable --quote "<a line of your change that shows it>" --note "<what you checked>"',
        'Answer broken when it is broken and you cannot fix it: a person decides then. Never answer kept without having looked: your answer is shown as yours.',
        ...(more > 0 ? [`${more} more ${more === 1 ? 'is' : 'are'} asked once these are answered.`] : []),
    ].join('\n');
}

/** The heading a rule sits under, when it has one: it often says what the rule is for. */
const narrowedTo = (rule: RuleStatus): string => (rule.under ? ` (under "${rule.under}")` : '');

export function reviewAckMessage(items: ReviewTaskItem[], attempt: number): string {
    const listed = items.slice(0, MAX_LISTED).map(i => `- ${i.file}:${i.start} \`${i.function}\`: ${i.questions[0]}`);
    return [
        `${items.length} risky changed function(s) have not been reviewed (attempt ${attempt} of ${STOP_MAX_ATTEMPTS}).`,
        'Call rigour_review with mode "agent" for the questions, check each function, then rigour_review_ack it:',
        ...listed,
    ].join('\n');
}

export function stopMessage(findings: Failure[], attempt: number): string {
    const listed = findings.slice(0, MAX_LISTED).map(f => {
        const where = `${f.files?.[0] ?? '?'}:${f.line ?? '?'}`;
        return `- [${(f.severity || 'medium').toUpperCase()}] ${where} ${f.title}${f.hint ? `\n  Fix: ${f.hint}` : ''}`;
    });
    const more = findings.length > MAX_LISTED ? [`- …and ${findings.length - MAX_LISTED} more (run \`rigour review\`).`] : [];
    return [
        `Rigour review found ${findings.length} issue(s) to fix in what this branch changed (attempt ${attempt} of ${STOP_MAX_ATTEMPTS}).`,
        'Fix them before finishing, or explain why a finding is wrong:',
        ...listed,
        ...more,
    ].join('\n');
}
