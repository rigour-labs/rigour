/**
 * `rigour hooks stop --tool claude|codex|cursor`: the stop hook.
 *
 * When the agent is about to finish, review the branch against where it left main
 * (on main, what this session changed since the commit it started from), so
 * committing hides nothing, and keep it working on findings that must be fixed.
 * A stop with nothing to review is logged as such, never as a clean pass, and a stop after a turn
 * that changed nothing since the last review is let through without repeating it. Each
 * tool's contract:
 *   - Claude Code `Stop`: print {"decision":"block","reason":...}; `stop_hook_active`
 *     marks a stop that a hook already extended.
 *   - Codex `Stop`: as Claude Code's; the reason becomes the agent's next prompt.
 *   - Cursor `stop`: print {"followup_message": ...}; `loop_count` counts follow-ups.
 *
 * It never traps an agent: at most STOP_MAX_ATTEMPTS blocks per session, counted
 * outside the workspace (session-state.ts) so the agent cannot reset it. A review
 * that fails (bad config, git error) blocks once with the reason, then lets the
 * agent stop: a broken setup is surfaced, not silently skipped.
 */
import fs from 'fs-extra';
import { hookProfileConflict } from '@rigour-labs/core/profile';
import path from 'path';
import { REPORT_ONLY_PREFIX, reportOnly } from './report-only.js';
import {
    alreadyReviewed, appendAgentEvent, appendTaskEvent, clearStopAttempts, countUsage, loadCountedConfig, takeStock, uncountedNotes, nextStopAttempt, recordFixLessons, recordReviewed, recordReviewOutcome, workFingerprint,
    sessionBaseline, STOP_MAX_ATTEMPTS, stopReview, teamMessage, untaught, recordTaught, captureHumanEdits, wordingRequest, Logger, type Config,
    changeSoFar, readLessons, heldLast, mayAskWording, repositoryTop, ruleWordingRequest,
} from '@rigour-labs/core';
import type { AgentTool } from '../agents/event.js';
import { questionAtFinish } from '../agents/person-part.js';
import { gitCommonDir } from '../enabled-marker.js';
import { planAtStop } from '../agents/plan-finish.js';

export type StopTool = AgentTool;

export interface StopPayload {
    cwd?: string;
    session_id?: string;
    conversation_id?: string;
    stop_hook_active?: boolean;
    loop_count?: number;
    cursor_version?: string;
    status?: string;
}

export async function hooksStopCommand(told: StopTool, stdin: string, fallbackCwd: string): Promise<string> {
    const payload = parsePayload(stdin);
    const tool = payload.cursor_version ? 'cursor' : told; // Cursor also runs the hooks written for Claude Code
    // The whole checkout, wherever in it the agent's shell ended up.
    const from = payload.cwd || fallbackCwd;
    const cwd = repositoryTop(from) ?? from;
    const named = payload.session_id || payload.conversation_id;
    const held = await judgedAtStop(tool, payload, cwd, named || 'default');
    if (held || !named || (tool === 'cursor' && (payload.loop_count ?? 0) >= STOP_MAX_ATTEMPTS)) return held;
    const wording = await wordingAtFinish(tool, payload, cwd, named);
    // Finishing: the one moment a question for the person breaks into nothing. Cursor's stop has no line for them.
    if (wording || tool === 'cursor') return wording;
    const question = questionAtFinish(cwd, named);
    return question ? JSON.stringify({ systemMessage: question }) : '';
}

async function judgedAtStop(tool: StopTool, payload: StopPayload, cwd: string, session: string): Promise<string> {
    if (!shouldReview(tool, payload)) return '';
    const conflict = hookProfileConflict(cwd);
    if (conflict) { // never reviewed with another profile's state
        process.stderr.write(`Rigour stop review: ${conflict}\n`);
        return '';
    }
    // Cursor cannot accept another follow-up, but the last repair still needs a verdict.
    if (tool === 'cursor' && (payload.loop_count ?? 0) >= STOP_MAX_ATTEMPTS) return reviewAtStop(tool, cwd, session, true);
    // The plan a person approved, when there is one, judges the finish with the review (agents/plan-finish.ts).
    return planAtStop({ tool, cwd, session }, () => reviewAtStop(tool, cwd, session));
}

async function reviewAtStop(tool: StopTool, cwd: string, session: string, atLimit = false): Promise<string> {
    // A turn that changed nothing since the last review has nothing new to say: no repeated list.
    let attempt: number | undefined;
    try {
        const loaded = await loadHookConfig(cwd);
        // The team can approve or withdraw a correction without changing this checkout.
        const reportingOnly = reportOnly(cwd, loaded);
        const lessons = readLessons(cwd).filter(l => l.state === 'verified');
        const context = JSON.stringify([reportingOnly, lessons]);
        const fingerprint = workFingerprint(cwd, ['.rigour', loaded.output?.report_path ?? 'rigour-report.json', 'rigour-fix-packet.json'], context);
        if (alreadyReviewed(cwd, session, fingerprint)) return '';
        attempt = nextStopAttempt(cwd, session);
        const exhausted = atLimit || attempt > STOP_MAX_ATTEMPTS;
        // The gates' progress lines go to a log file in the git directory, as the push gate's do: the agent's terminal
        // shows the verdict only (RIGOUR_VERBOSE: on stderr as they happen).
        const current = Math.min(attempt, STOP_MAX_ATTEMPTS);
        const run = () => stopReview(cwd, loaded, current, sessionBaseline(cwd, session));
        const logged: string[] = [];
        const review = process.env.RIGOUR_VERBOSE ? await run() : await Logger.into(logged, run);
        if (logged.length) writeHookLog(cwd, STOP_LOG, [`## log\n${logged.join('\n')}`]);
        // A team's first week: what would have held the agent is said, and the agent finishes (report-only.ts).
        const reporting = review.block && reportingOnly;
        if (reporting) process.stderr.write(`${REPORT_ONLY_PREFIX} the agent would have been held to fix:\n${review.message}\n`);
        // Bound automatic retries, never the recheck. A repair after the last attempt still has to be evaluated.
        const decision = reporting || exhausted ? { ...review, block: false } : review;
        const nothing = decision.reviewedFiles.length === 0;
        appendAgentEvent(cwd, { type: 'stop_review', tool, session, blocked: decision.block, blocking: decision.blocking, against: decision.against, ...(decision.held.length ? { findings: decision.held.slice(0, 20) } : {}), ...(nothing ? { nothing_to_review: true } : {}) });
        appendTaskEvent(cwd, { kind: 'stop-review', agent: tool, session, blocked: decision.block, blocking: decision.blocking, files: decision.reviewedFiles });
        if (nothing) process.stderr.write(`Rigour stop review: nothing to review against ${decision.against}.\n`);
        countUsage('stop_review', 1, { agent: tool });
        if (decision.block) countUsage(attempt > 1 ? 'stop_block_repeat' : 'stop_block', 1, { agent: tool });
        // A broken or unanswered rule is not settled by finishing again: the same work is held until the attempts run out.
        recordReviewed(cwd, session, review.rulesOpen && !reporting ? undefined : fingerprint);
        if (exhausted && review.block && !reporting) {
            return review.rulesOpen ? tellPerson(tool, 'Automatic retries stopped. Team rules remain unresolved.\n' + review.message) : '';
        }
        const capture = recordReviewOutcome(cwd, decision.findings, decision.reviewedFiles, 'stop');
        await recordFixLessons(cwd, capture.fixes).catch(() => undefined); // learning never blocks the agent
        let corrections = '';
        try {
            captureHumanEdits(cwd); // a person's change to what the agent wrote: the agent words it, the person is asked
            corrections = wordingRequest(cwd, session, !reportingOnly);
        } catch {
            // learning never blocks the agent
        }
        // What the team learned that applies here, each lesson or rule asked once per session: a senior's question, not a loop.
        const fresh = untaught(cwd, session, decision.guidance.map(g => g.key));
        const guidance = decision.guidance.filter(g => fresh.includes(g.key));
        recordTaught(cwd, session, fresh);
        const asides = [guidance.length ? teamMessage(guidance) : '', corrections].filter(Boolean);
        const uncounted = notCounted(cwd);
        if (!decision.block) {
            clearStopAttempts(cwd, session);
            // Nothing to hold the agent for: what does not count is said to the person beside it.
            if (exhausted || !asides.length || reportingOnly) return uncounted ? tellPerson(tool, uncounted) : '';
        }
        // An unchecked order holds the review, but must not prevent the team from clarifying that order.
        // The approval code goes only to the person, never in the reason sent back to the writer.
        let question: string | undefined;
        if (decision.onlyUncheckedRules && loaded.gates.team_rules?.ask_agent !== false && session !== 'default') {
            try {
                if (mayAskWording(cwd, session)) asides.push(ruleWordingRequest(cwd, session, changeSoFar(cwd, sessionBaseline(cwd, session))));
                if (tool !== 'cursor') question = questionAtFinish(cwd, session);
            } catch {
                // A missing proposal cannot clear the outstanding check.
            }
        }
        return blockWith(tool, [decision.block ? decision.message : '', ...asides, uncounted].filter(Boolean).join('\n\n'), question);
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        process.stderr.write(`Rigour stop review failed: ${reason}\n`);
        attempt ??= nextStopAttempt(cwd, session);
        return !atLimit && attempt === 1
            ? blockWith(tool, `Rigour could not review this change: ${reason}\nFix the cause (often rigour.yml) and finish again; the next stop is not blocked.`)
            : '';
    }
}

/**
 * With nothing left to settle: a rule of the team's that nothing can check, for the agent to word so that something can
 * (core rules/rule-wording.ts). Rare by itself, and never while a team is in its report-only week.
 */
async function wordingAtFinish(tool: StopTool, payload: StopPayload, cwd: string, session: string): Promise<string> {
    try {
        if (!shouldReview(tool, payload) || hookProfileConflict(cwd) || heldLast(cwd, session) || !mayAskWording(cwd, session)) return '';
        const config = await loadHookConfig(cwd);
        const rules = config.gates.team_rules;
        if (rules?.enabled === false || rules?.ask_agent === false || reportOnly(cwd, config)) return '';
        const request = ruleWordingRequest(cwd, session, changeSoFar(cwd, sessionBaseline(cwd, session)));
        return request ? blockWith(tool, request) : '';
    } catch {
        return ''; // a rule's wording never holds an agent that is done
    }
}

/** What was written here that only a person may decide, said once (core uncounted.ts); never a reason to fail a review. */
function notCounted(cwd: string): string {
    try {
        const { looser, changed } = loadCountedConfig(cwd);
        return uncountedNotes(cwd, looser, changed).join('\n');
    } catch {
        return '';
    }
}

/** Shown to the person as the agent finishes, where the tool has a place for it. */
function tellPerson(tool: StopTool, message: string): string {
    process.stderr.write(`Rigour: ${message}\n`);
    return tool !== 'cursor' ? JSON.stringify({ systemMessage: `Rigour: ${message}` }) : '';
}

function blockWith(tool: StopTool, message: string, systemMessage?: string): string {
    return tool !== 'cursor' ? JSON.stringify({ decision: 'block', reason: message, systemMessage }) : JSON.stringify({ followup_message: message });
}

/** Review only a finished turn; Cursor's aborted or errored runs are left alone. */
function shouldReview(tool: StopTool, payload: StopPayload): boolean {
    if (tool === 'cursor') return (payload.status ?? 'completed') === 'completed';
    return true;
}

function parsePayload(stdin: string): StopPayload {
    try {
        const parsed = JSON.parse(stdin || '{}');
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

/** The stop review's log file, in the repository's `.git/rigour/`. */
const STOP_LOG = 'stop-review.log';

/**
 * A hook's log, written over in the repository's `.git/rigour/` (shared by the stop and push hooks); its path, or
 * undefined where the git directory cannot be written (the verdict still says everything that blocks).
 */
export function writeHookLog(repo: string, name: string, sections: string[]): string | undefined {
    const common = gitCommonDir(repo);
    if (!common) return undefined;
    const file = path.join(common, 'rigour', name);
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${sections.join('\n\n')}\n`);
        return file;
    } catch {
        return undefined;
    }
}

/** The repository's rigour.yml, or the defaults, less what an agent loosened (core counted-config.ts); shared by every hook. */
export async function loadHookConfig(cwd: string): Promise<Config> {
    takeStock(cwd);
    return loadCountedConfig(cwd).config;
}
