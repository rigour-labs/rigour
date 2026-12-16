/**
 * `rigour hooks push --stdin`: the gate before an agent's `git push` (Claude Code PreToolUse on
 * Bash). Everything a push should pass, on what the branch changed since it left main, committed,
 * uncommitted and new files alike:
 *   - the review's findings that must be fixed (as at stop: critical, proven high, security, dead
 *     code), migrations out of order, a merge conflict with main and mentions of deleted files;
 *   - the repository's own formatter, linter, type checker and related tests (review/toolchain.ts);
 *   - the reviewer, when review.reviewer.enabled (review/reviewer.ts): with `on_push: wait` the push
 *     waits for its verdict; with `background` (the default) the push goes through once the checks
 *     above pass and the pushed commit is reviewed in a worktree of its own, the verdict reaching
 *     the store, a notification and `rigour review --status`.
 * Exit 2 blocks the push and tells the agent each failure; the full output goes to a log file.
 * Any other Bash command, or `git push --dry-run`, passes untouched.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { hookProfileConflict } from '@rigour-labs/core/profile';
import { gateInOwnProfile } from './push-elsewhere.js';
import {
    appendTaskEvent, branchBase, branchFailures, captureHumanEdits, diffFromGit, hookGoalDescription, itemLine, recordGoal, mergeBaseOf, resolveReviewer, reviewChange, reviewerCapReached, reviewerInputs, reviewerBlocks, runReviewer, runToolchain, startBackgroundReview, typedChecksReason,
    type Config, type Failure, type ReviewerResult,
} from '@rigour-labs/core';
import { loadHookConfig } from './hooks-stop.js';
import { recordToolStart, toolCallId } from './shell-writes.js';
import { REPORT_ONLY_PREFIX, reportOnly } from './report-only.js';

/** The typed checks' time limit at push: a minute, since a person waits on it. */
const PUSH_TYPED_TIMEOUT_MS = 60_000;

export interface PushGateResult {
    /** 0 lets the push run; 2 blocks it. */
    exitCode: 0 | 2;
    /** What the agent is told when blocked. */
    message: string;
}

export async function hooksPushCommand(stdin: string, fallbackCwd: string): Promise<PushGateResult> {
    const payload = parse(stdin);
    // Every shell call: when it started, so the edit check after it finds the files it wrote (shell-writes.ts).
    const started = repositoryOf(payload.cwd ?? fallbackCwd);
    const call = toolCallId(payload);
    if (started && call) recordToolStart(started, call); // for another profile's repository, kept by the call's id alone
    const command = String(payload.tool_input?.command ?? '');
    if (!isPush(command)) return { exitCode: 0, message: '' };
    const from = payload.cwd ?? fallbackCwd;
    const target = pushTarget(command); // `cd ../x` and `git -C ../x` are where the agent's shell was
    const repo = repositoryOf(target ? path.resolve(from, target) : from);
    if (!repo) return { exitCode: 0, message: '' };
    // A push to a repository of another profile is gated under that profile, never with this one's state.
    const conflict = hookProfileConflict(repo);
    if (conflict) return await gateInOwnProfile(repo, payload, conflict);
    return pushGate(repo);
}

/**
 * Where a push gate's message goes. Claude Code feeds a block's stderr (exit 2) back to the agent but shows no one the stderr
 * of a hook that exits 0, so a note on a push that goes ahead (a review starting, or skipped by a cap) is PreToolUse context
 * on stdout. git's pre-push hook speaks to the person at the terminal: stderr.
 */
export function pushHookOutput(result: { exitCode: number; message: string }, git: boolean): { stdout?: string; stderr?: string } {
    if (!result.message) return {};
    if (git || result.exitCode !== 0) return { stderr: result.message };
    return { stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: result.message } }) };
}

/** The gate itself, on the repository's branch against main: shared by the agent hook and git's pre-push (hooks-git.ts). */
export async function pushGate(dir: string): Promise<PushGateResult> {
    const repo = repositoryOf(dir);
    if (!repo) return { exitCode: 0, message: '' };
    const branch = branchBase(repo);
    if (!branch) return { exitCode: 0, message: '' }; // no main branch to measure against: nothing to gate
    const base = mergeBaseOf(repo, branch.mainRef);
    const config = await loadHookConfig(repo);
    try {
        captureHumanEdits(repo); // a person's change to what an agent wrote, before it leaves the machine
    } catch {
        // learning never blocks a push
    }
    const failures = await gates(repo, base, branch.mainRef, config);
    appendTaskEvent(repo, { kind: 'push', passed: failures.lines.length === 0, failed: failures.lines.length });
    if (failures.lines.length === 0) return { exitCode: 0, message: await backgroundReviewNote(repo, branch.mainRef, config) };
    const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-push-')), 'gates.log');
    fs.writeFileSync(log, failures.log.join('\n\n'));
    const against = `${path.basename(repo)} against ${branch.mainRef.replace(/^refs\/(remotes\/|heads\/)/, '')} (full output: ${log})`;
    // A team's first week: the push goes ahead, and the agent and the terminal are told what would have stopped it.
    if (reportOnly(repo, config)) return { exitCode: 0, message: [`${REPORT_ONLY_PREFIX} the push would have been blocked: ${failures.lines.length} check(s) failed for ${against}:`, ...failures.lines].join('\n') };
    return {
        exitCode: 2,
        message: [`Push blocked: ${failures.lines.length} check(s) failed for ${against}. Fix each, then push again:`, ...failures.lines].join('\n'),
    };
}

async function gates(repo: string, base: string, mainRef: string, config: Config): Promise<{ lines: string[]; log: string[] }> {
    const baseName = mainRef.replace(/^refs\/(remotes\/|heads\/)/, '');
    const lines: string[] = [];
    const log: string[] = [];
    const source = { mode: 'since' as const, commit: base };
    const diff = diffFromGit(repo, source);
    const goalDescription = await hookGoalDescription(repo, config);
    // A person waits on the push: the typed checks get a minute here, their full limit in a review or in CI.
    const review = await reviewChange({ cwd: repo, config, compareTests: false, diff, source, typed: true, typedTimeoutMs: PUSH_TYPED_TIMEOUT_MS, ...(goalDescription !== undefined ? { goalDescription } : {}) });
    recordGoal(repo, 'push', goalDescription, review);
    // What the review reports is what must be fixed (quiet.ts `mustFix`); the stop hook uses the same set.
    const mustFix = [...review.findings, ...branchFailures(repo, base, mainRef, config)];
    for (const f of mustFix) lines.push(`- ${finding(f)}`);
    // A check that could not run is never a pass: a checkout that cannot prove the change blocks it.
    if (review.status === 'ERROR') for (const id of review.gateErrors) lines.push(`- ${id} could not run${id === 'typed-checks-unavailable' && typedChecksReason(review) ? `: ${typedChecksReason(review)}` : ''}`);
    for (const tool of await runToolchain(repo, Object.keys(review.changedLines), config, review.changedLines, base)) {
        if (tool.status === 'fail') {
            // A tool that names places (the lint overlay, knip) gets one line per place, like a finding.
            lines.push(...(tool.lines?.length ? tool.lines.map(line => `- ${tool.tool}: ${line}`) : [`- ${tool.tool} failed: ${tool.command}`]));
            log.push(`## ${tool.tool}: ${tool.command}\n${tool.output ?? ''}`);
        }
    }
    const settings = resolveReviewer(config);
    if (settings.enabled && settings.on_push === 'wait') {
        const reviewer = await runReviewer(repo, baseName, config, undefined, undefined, { trigger: 'push', ...reviewerInputs(review) });
        if (reviewerBlocks(reviewer)) lines.push(...reviewerLines(reviewer));
    }
    return { lines, log };
}

/** Once the checks pass: start the model review of the pushed commit without holding the push, and say so. */
async function backgroundReviewNote(repo: string, mainRef: string, config: Config): Promise<string> {
    const reviewer = resolveReviewer(config);
    if (!reviewer.enabled || reviewer.on_push !== 'background') return '';
    const head = gitOutput(repo, ['rev-parse', 'HEAD']);
    const branch = gitOutput(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (!head || !branch || branch === 'HEAD') return '';
    const base = mainRef.replace(/^refs\/(remotes\/|heads\/)/, '');
    // A reached cap is said, never hidden behind "it runs in the background": that run would only skip.
    const capped = await reviewerCapReached(repo, config).catch(() => undefined);
    if (capped) return `Rigour: the model review of ${head.slice(0, 9)} was skipped: ${capped}.`;
    const log = await startBackgroundReview(repo, { head, branch, base }, [process.execPath, process.argv[1], 'hooks', 'review-background', '--commit', head, '--branch', branch, '--base', base]);
    return log ? `Rigour: the model review of ${head.slice(0, 9)} runs in the background (rigour review --status; log: ${log}). Run \`rigour review --reviewer --full\` before asking for a human review.` : '';
}

function gitOutput(cwd: string, args: string[]): string | undefined {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    return result.status === 0 ? result.stdout.trim() : undefined;
}

function finding(f: Failure): string {
    return `[${(f.severity ?? 'medium').toUpperCase()}] ${f.files?.[0] ?? '?'}:${f.line ?? '?'} ${f.title}${f.hint ? ` (fix: ${f.hint})` : ''}`;
}

function reviewerLines(result: ReviewerResult): string[] {
    if (result.outcome === 'unavailable') return [`- reviewer gave no verdict: ${result.reason}`];
    return result.items.map(item => `- reviewer: ${itemLine(item).replace(/\n\s+/g, ' ')}`);
}

/**
 * A real push: `git push` (or `git -C dir push`) where a command starts (the beginning, or after
 * `;`, `&&`, `||`, `|` or a newline), not a dry run. The words inside an argument or a quoted
 * string (`--disallowedTools "Bash(git push:*)"`) are not a push.
 */
export function isPush(command: string): boolean {
    return /(?:^|[;&|\n]\s*)git(?:\s+-C\s+(?:"[^"]*"|'[^']*'|\S+))?\s+push(?:\s|$)/.test(command.trim()) && !/--dry-run\b/.test(command);
}

/** The directory the push runs in: `cd <dir> && git push` or `git -C <dir> push`. */
export function pushTarget(command: string): string | undefined {
    const match = command.match(/(?:^|&&|;|\|\|)\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/) ?? command.match(/git\s+-C\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/);
    const dir = match?.slice(1).find(Boolean);
    return dir?.replace(/^~(?=\/|$)/, os.homedir());
}

/** The repository a directory is in, or undefined outside one. */
export function repositoryOf(dir: string): string | undefined {
    const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' });
    return result.status === 0 ? result.stdout.trim() : undefined;
}

function parse(stdin: string): { cwd?: string; tool_use_id?: unknown; session_id?: unknown; tool_input?: { command?: unknown }; [key: string]: unknown } {
    try {
        const parsed = JSON.parse(stdin || '{}');
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}
