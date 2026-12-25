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
 * Every commit the push sends is also read on its own for credentials (push-history.ts): a key one commit adds and a
 * later one removes still reaches the remote's history.
 * Exit 2 blocks the push and tells the agent each failure; the full output goes to a log file in the git directory
 * (.git/rigour/push-gates.log, overwritten on each push), named only when the push fails.
 * A check that could not run (a gate that crashed, a tool missing, dependencies not installed) is
 * said and never blocks, except the credential check, which fails closed. In report-only every
 * failure is only said, except a real credential the push would add (at the tip or in any pushed commit), which is
 * still refused.
 * Any other Bash command, or `git push --dry-run`, passes untouched.
 */
import { spawnSync } from 'child_process';
import os from 'os';
import path from 'path';
import { hookProfileConflict } from '@rigour-labs/core/profile';
import { gateInOwnProfile } from './push-elsewhere.js';
import {
    appendTaskEvent, branchBase, checkoutTop, branchFailures, isCredentialFinding, loadCountedConfig, uncountedNotes, SECURITY_PATTERNS_GATE, captureHumanEdits, diffFromGit, hookGoalDescription, itemLine, recordGoal, mergeBaseOf, resolveReviewer, reviewChange, reviewerCapReached, reviewerInputs, reviewerBlocks, ruleWhere, runReviewer, runToolchain, startBackgroundReview, typedChecksReason,
    Logger, needsRuleCheck, pushOnlyRule, readRepoRules, type Config, type Failure, type ReviewerResult,
} from '@rigour-labs/core';
import { loadHookConfig, writeHookLog } from './hooks-stop.js';
import { recordToolStart, toolCallId } from './shell-writes.js';
import { REPORT_ONLY_PREFIX, reportOnly } from './report-only.js';
import { planAtPush } from '../agents/plan-finish.js';
import { HEAD_PUSH, pushedCredentialLines, pushedCredentials, type PushedRange } from './push-history.js';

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
    const command = String(payload.tool_input?.command ?? '');
    const from = payload.cwd ?? fallbackCwd;
    shellCallStarts(from, command, toolCallId(payload));
    if (!isPush(command)) return { exitCode: 0, message: '' };
    const target = pushTarget(command); // `cd ../x` and `git -C ../x` are where the agent's shell was
    const repo = repositoryOf(target ? path.resolve(from, target) : from);
    if (!repo) return { exitCode: 0, message: '' };
    // A push to a repository of another profile is gated under that profile, never with this one's state.
    const conflict = hookProfileConflict(repo);
    if (conflict) return await gateInOwnProfile(repo, payload, conflict);
    return pushGate(repo, HEAD_PUSH, { command, session: String(payload.session_id ?? payload.conversation_id ?? '') || undefined });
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

/**
 * The gate itself, on the repository's branch against main: shared by the agent hook and git's pre-push (hooks-git.ts).
 * `pushed` is what the push sends, every commit of it read for credentials (push-history.ts): the checked-out commit
 * less what any remote has, unless git's pre-push says more. The gates' own logging goes to a log file in the git
 * directory, overwritten on each push: the output is the verdict and the findings, and names the log only on a failure.
 */
export async function pushGate(dir: string, pushed: PushedRange = HEAD_PUSH, agent?: { session?: string; command?: string }): Promise<PushGateResult> {
    const repo = repositoryOf(dir);
    if (!repo) return { exitCode: 0, message: '' };
    const config = await loadHookConfig(repo);
    const logged: string[] = [];
    const run = () => gateRun(repo, pushed, config, agent);
    // RIGOUR_VERBOSE: the gates' logging on stderr as it happens, as before.
    const { failures, branch } = process.env.RIGOUR_VERBOSE ? await run() : await Logger.into(logged, run);
    const log = writePushLog(repo, [...(logged.length ? [`## log\n${logged.join('\n')}`] : []), ...failures.log]);
    if (branch) appendTaskEvent(repo, { kind: 'push', passed: failures.lines.length === 0, failed: failures.lines.length });
    const advice = [couldNotRunAdvice(failures.couldNotRun), ...uncounted(repo)].filter(Boolean).join('\n');
    if (failures.lines.length === 0) return { exitCode: 0, message: [advice, branch ? await backgroundReviewNote(repo, branch.mainRef, config) : ''].filter(Boolean).join('\n') };
    const against = `${path.basename(repo)}${branch ? ` against ${branch.mainRef.replace(/^refs\/(remotes\/|heads\/)/, '')}` : ''}${log ? ` (full output: ${log})` : ''}`;
    if (reportOnly(repo, config)) return reportOnlyResult(failures, against, advice);
    return {
        exitCode: 2,
        message: [`Push blocked: ${failures.lines.length} check(s) failed for ${against}. Fix each, then push again:`, ...failures.lines, ...failures.help, ...(advice ? [advice] : [])].join('\n'),
    };
}

/** The repositories a command works in: where the agent's shell is, and where the command first goes (`cd ../x`, `git -C ../x`). */
export function repositoriesOf(from: string, command: string): string[] {
    const here = repositoryOf(from);
    const target = pushTarget(command);
    const there = target === undefined ? undefined : path.resolve(from, target);
    const other = there && checkoutTop(there) !== checkoutTop(from) ? repositoryOf(there) : undefined;
    return [here, other].filter((repo): repo is string => !!repo);
}

/** Every shell call: when it started, so the check after it finds what it wrote (shell-writes.ts), and before a commit takes it in, what a person changed so far. */
export function shellCallStarts(from: string, command: string, call: string | undefined): void {
    for (const repo of repositoriesOf(from, command)) {
        if (call) recordToolStart(repo, call); // for another profile's repository, kept by the call's id alone
        if (isCommit(command)) takeCorrections(repo);
    }
}

/** A person's edits to an agent's work, kept to ask about: never in the way of the command or the push. */
function takeCorrections(repo: string): void {
    try {
        if (!hookProfileConflict(repo)) captureHumanEdits(repo);
    } catch {
        // learning never blocks
    }
}

/** What was written here that only a person may decide, said once (core uncounted.ts). */
function uncounted(repo: string): string[] {
    try {
        const { looser, changed } = loadCountedConfig(repo);
        return uncountedNotes(repo, looser, changed).map(note => `Rigour: ${note}`);
    } catch {
        return [];
    }
}

/** Every gate the push runs: the pushed commits' credentials, then (with a main branch to measure against) the branch's. */
async function gateRun(repo: string, pushed: PushedRange, config: Config, agent?: { session?: string; command?: string }): Promise<{ failures: GateFailures; branch?: ReturnType<typeof branchBase> }> {
    const out: GateFailures = { lines: [], credentials: [], credentialFound: false, couldNotRun: [], log: [], help: [] };
    const historyFiles = pushedCommitCredentials(repo, pushed, config, out);
    let branch = branchBase(repo);
    // On a local main or a custom default branch, the checked-out branch
    // can be the very tip being pushed. Compare with what the remote had.
    if (pushed.exclude.length && (!branch || (branch.onMain && branch.mainRef.startsWith('refs/heads/')))) {
        const base = gitOutput(repo, ['merge-base', '--octopus', 'HEAD', ...pushed.exclude]);
        if (!base) {
            out.lines.push('- Team rules not checked. Fetch the remote history and retry the push.');
            return { failures: out };
        }
        branch = { base, mainRef: base, onMain: true };
    }
    if (agent?.command && config.gates.team_rules?.enabled !== false &&
        /(?:^|[;&|\n]\s*)git(?:\s+-C\s+(?:"[^"]*"|'[^']*'|\S+))?\s+push\b[^;&|\n]*\s["']?--no-verify["']?(?=[\s;&|]|$)/.test(agent.command.trim())) {
        const current = readRepoRules(repo);
        const prior = branch ? readRepoRules(repo, mergeBaseOf(repo, branch.mainRef)) : [];
        const rules = [...current, ...prior.filter(r => !current.some(c => c.id === r.id))];
        for (const rule of rules.filter(pushOnlyRule)) {
            if (rule.requirement) out.lines.push('- ' + ruleWhere(rule) + ' ' + rule.text + ' Run the push with verification enabled.');
        }
    }
    if (!branch) return { failures: out }; // no main branch to measure against: only the credential check applies
    const base = mergeBaseOf(repo, branch.mainRef);
    takeCorrections(repo); // a person's change to what an agent wrote, before it leaves the machine
    await gates(repo, base, branch.mainRef, config, out, historyFiles);
    // The plan a person approved, when there is one (agents/plan-finish.ts); git's own hook runs it for a person's push too.
    out.lines.push(...await planAtPush(repo, agent));
    return { failures: out, branch };
}

/**
 * Each pushed commit's own added lines, read for credentials: a key one commit adds and a later one removes is still in
 * the history the push sends, which the branch's net change never shows. Fails closed. The files named, so the review's
 * own credential finding in the same file is not said twice.
 */
function pushedCommitCredentials(repo: string, pushed: PushedRange, config: Config, out: GateFailures): Set<string> {
    const security = config.gates?.security;
    if (security?.enabled === false || security?.hardcoded_secrets === false) return new Set(); // the team turned the credential check off
    try {
        const result = pushedCredentials(repo, pushed);
        if (result.unchecked) out.couldNotRun.push({ line: `- ${result.unchecked} older commit(s) in this push were not read for credentials: only the newest ${result.checked} are`, checks: 1 });
        if (result.found.length === 0) return new Set();
        const { lines, help } = pushedCredentialLines(result.found);
        for (const line of lines) blockOn(out, line, true);
        out.credentialFound = true;
        out.help.push(help);
        return new Set(result.found.map(found => found.file));
    } catch (error) {
        blockOn(out, `- the pushed commits could not be read, so this push was not checked for credentials: ${errorText(error)}`, true);
        return new Set();
    }
}

/** The gates' log, in the git directory, overwritten on each push; undefined when it cannot be written. */
function writePushLog(repo: string, sections: string[]): string | undefined {
    return writeHookLog(repo, PUSH_LOG, sections);
}

/** The push gate's log file, in the repository's `.git/rigour/`. */
const PUSH_LOG = 'push-gates.log';

/**
 * A team's first week: the push goes ahead, and the agent and the terminal are told what would have stopped it. A real
 * credential is the exception: setup and --help promise it is still refused, and a pushed key cannot be taken back. The
 * message says which is which: what was blocked (the credential) and what would have been blocked but was not.
 */
function reportOnlyResult(failures: GateFailures, against: string, advice: string): PushGateResult {
    if (failures.credentials.length === 0) {
        return { exitCode: 0, message: [`${REPORT_ONLY_PREFIX} the push would have been blocked: ${failures.lines.length} check(s) failed for ${against}:`, ...failures.lines, ...(advice ? [advice] : [])].join('\n') };
    }
    const others = failures.lines.filter(line => !failures.credentials.includes(line));
    const what = failures.credentialFound ? 'this push adds a credential' : 'this push could not be checked for credentials';
    return {
        exitCode: 2,
        message: [
            `Push blocked: ${what}, which report-only still refuses (a pushed key cannot be taken back), for ${against}. Remove it (read it from an environment variable or a secrets file), then push again:`,
            ...failures.credentials,
            ...failures.help,
            ...(others.length ? [`Not blocked (report only; \`rigour setup --block\` makes them block): ${others.length} other check(s) failed that would have blocked this push:`, ...others] : []),
            ...(advice ? [advice] : []),
        ].join('\n'),
    };
}

/**
 * `lines`: what blocks the push. `credentials`: the lines among them that block even in report-only (a real credential,
 * or a credential check that could not run: it fails closed); `credentialFound` when one is a credential found, not a
 * check that could not run. `couldNotRun`: checks that could not run, said, never a block (a line, and how many checks
 * it names). `help`: how to fix what blocks, said once after the lines.
 */
interface GateFailures { lines: string[]; credentials: string[]; credentialFound: boolean; couldNotRun: NotRun[]; log: string[]; help: string[] }

/** A line on checks that could not run, and how many checks it names (the project's tools one install stopped share one). */
interface NotRun { line: string; checks: number }

/** The note on what did not check this push: its count is the checks its lines name, never the lines. */
function couldNotRunAdvice(notRun: NotRun[]): string {
    if (!notRun.length) return '';
    const checks = notRun.reduce((sum, entry) => sum + entry.checks, 0);
    return [`Rigour: ${checks} check${checks === 1 ? '' : 's'} could not run, so ${checks === 1 ? 'it' : 'they'} did not check this push (not blocking):`, ...notRun.map(entry => entry.line)].join('\n');
}

async function gates(repo: string, base: string, mainRef: string, config: Config, out: GateFailures, historyFiles: Set<string>): Promise<void> {
    const review = await runReview(repo, base, config, out);
    if (!review) return;
    // What the review reports is what must be fixed (quiet.ts `mustFix`); the stop hook uses the same set. A credential a
    // pushed commit adds is already said, with the commit, by the history check.
    for (const f of review.findings) {
        const credential = isCredentialFinding(f);
        if (credential && historyFiles.has(f.files?.[0] ?? '')) continue;
        blockOn(out, `- ${finding(f)}`, credential);
        if (credential) out.credentialFound = true;
    }
    try {
        for (const f of branchFailures(repo, base, mainRef, config)) out.lines.push(`- ${finding(f)}`);
    } catch (error) {
        out.couldNotRun.push({ line: `- the branch checks (migrations, merge conflicts, deleted files) could not run: ${errorText(error)}`, checks: 1 });
    }
    // A check that could not run proves nothing either way: said, never a block, but the credential check fails closed.
    for (const id of review.gateErrors) {
        if (id === SECURITY_PATTERNS_GATE) blockOn(out, `- ${id} could not run, so this push was not checked for credentials`, true);
        else out.couldNotRun.push({ line: `- ${id} could not run${id === 'typed-checks-unavailable' && typedChecksReason(review) ? `: ${typedChecksReason(review)}` : ''}`, checks: 1 });
    }
    for (const rule of (review.rules ?? []).filter(needsRuleCheck)) {
        out.lines.push("- Not checked independently: your team's rule at " + ruleWhere(rule) + ", which this change touches: " + short(rule.text));
    }
    for (const r of review.rulesDropped ?? []) out.couldNotRun.push({ line: `- your team's rule at ${ruleWhere(r)}, because this change takes it out or rewords it: ${short(r.text)}`, checks: 1 });
    await toolchainFailures(repo, base, config, review, out);
    const settings = resolveReviewer(config);
    if (settings.enabled && settings.on_push === 'wait') {
        const reviewer = await runReviewer(repo, mainRef.replace(/^refs\/(remotes\/|heads\/)/, ''), config, undefined, undefined, { trigger: 'push', ...reviewerInputs(review) });
        if (reviewer.outcome === 'unavailable') out.couldNotRun.push(...reviewerLines(reviewer).map(line => ({ line, checks: 1 })));
        else if (reviewerBlocks(reviewer)) out.lines.push(...reviewerLines(reviewer));
    }
}

const short = (rule: string) => (rule.length > 160 ? `${rule.slice(0, 159)}…` : rule);

/** A line that blocks the push; `credential`: in report-only too. */
function blockOn(out: GateFailures, line: string, credential: boolean): void {
    out.lines.push(line);
    if (credential) out.credentials.push(line);
}

/** The review of the branch, or undefined when it could not run: it carries the credential check, which then fails closed. */
async function runReview(repo: string, base: string, config: Config, out: GateFailures): Promise<Awaited<ReturnType<typeof reviewChange>> | undefined> {
    const source = { mode: 'since' as const, commit: base };
    try {
        const diff = diffFromGit(repo, source);
        const goalDescription = await hookGoalDescription(repo, config);
        // A person waits on the push: the typed checks get a minute here, their full limit in a review or in CI.
        const review = await reviewChange({ cwd: repo, config, compareTests: false, diff, source, typed: true, typedTimeoutMs: PUSH_TYPED_TIMEOUT_MS, ...(goalDescription !== undefined ? { goalDescription } : {}) });
        recordGoal(repo, 'push', goalDescription, review);
        return review;
    } catch (error) {
        blockOn(out, `- the review could not run, so this push was not checked for credentials: ${errorText(error)}`, true);
        out.log.push(`## review\n${error instanceof Error ? error.stack ?? error.message : String(error)}`);
        return undefined;
    }
}

/** The project's own tools: a failure blocks; one that could not run is said, once for the tools a missing install stopped alike. */
async function toolchainFailures(repo: string, base: string, config: Config, review: { changedLines: Record<string, Set<number>> }, out: GateFailures): Promise<void> {
    try {
        const unavailable = new Map<string, string[]>();
        for (const tool of await runToolchain(repo, Object.keys(review.changedLines), config, review.changedLines, base)) {
            if (tool.status === 'fail') {
                // A tool that names places (the lint overlay, knip) gets one line per place, like a finding.
                out.lines.push(...(tool.lines?.length ? tool.lines.map(line => `- ${tool.tool}: ${line}`) : [`- ${tool.tool} failed: ${tool.command}`]));
                out.log.push(`## ${tool.tool}: ${tool.command}\n${tool.output ?? ''}`);
            } else if (tool.status === 'unavailable') (unavailable.get(tool.command) ?? unavailable.set(tool.command, []).get(tool.command)!).push(tool.tool);
        }
        for (const [why, tools] of unavailable) out.couldNotRun.push({ line: `- ${tools.join(', ')}: ${why}`, checks: tools.length });
    } catch (error) {
        out.couldNotRun.push({ line: `- the project's own tools could not run: ${errorText(error)}`, checks: 1 });
    }
}

function errorText(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, 300);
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

/** A command that makes a commit: `git commit`, or `git -C dir commit`, where a command starts. */
export function isCommit(command: string): boolean {
    return /(?:^|[;&|\n(]\s*)git(?:\s+-[cC]\s+(?:"[^"]*"|'[^']*'|\S+))*\s+commit(?:[\s)]|$)/.test(command.trim());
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
