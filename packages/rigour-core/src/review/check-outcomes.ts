/**
 * How this repository treats each check: findings fixed versus dismissed.
 *
 * Every check gets a Beta(fixed + 1, dismissed + 1) posterior, so its mean is
 * the chance that a finding from it is worth acting on here, and it starts at
 * an honest 0.5 with no evidence. Advisory checks the team keeps dismissing are
 * muted once the evidence is clear; proven checks are never muted, because
 * quiet must not cost correctness.
 *
 * Files: .rigour/check-outcomes.json (the counts, a team may share them) and
 * reported-findings.json in this machine's local state (utils/local-state.ts:
 * which check each recent finding key came from, so a dismissal by key can be
 * attributed).
 */
import fs from 'fs';
import path from 'path';
import { telemetryCheckId } from '../telemetry/check-ids.js';
import { countUsage } from '../telemetry/telemetry.js';
import { readStateFile } from './trusted-state.js';
import { assertOwnRepository } from '../utils/profile.js';
import { localStatePath } from '../utils/local-state.js';
import { withFileLock, writeJsonAtomic } from '../utils/file-lock.js';
import { sharedFile, sharedFileToWrite } from '../utils/shared-files.js';

const OUTCOMES_FILE = path.join('.rigour', 'check-outcomes.json');
const REPORTED_FILE = 'reported-findings.json';
const MAX_REPORTED = 2000;

/** Outcomes a check needs before it can be muted, and the posterior mean below which it is. */
export const MUTE_MIN_OUTCOMES = 5;
export const MUTE_BELOW = 0.25;

export interface CheckOutcome {
    fixed: number;
    dismissed: number;
}

export interface CheckPrecision extends CheckOutcome {
    check: string;
    /** Posterior mean of Beta(fixed + 1, dismissed + 1). */
    precision: number;
    muted: boolean;
}

/**
 * A check is a gate and the rule within it: `ast` alone would mute complexity and parameter count together. The
 * numbers in a title are the finding's counts and limits (`File has 502 lines (max: 500)`), not its rule: they read
 * as `N`, so every finding of the rule counts for the same check.
 */
export function checkId(finding: { id?: string; rule?: string; title?: string }): string {
    const gate = finding.id ?? finding.rule ?? 'unknown';
    const title = finding.title?.trim().replace(/(?<![\w.-])\d+(?:\.\d+)?(?![\w.-]|\.\d)/g, 'N');
    return title ? `${gate}: ${title}` : gate;
}

export function precisionOf(outcome: CheckOutcome): number {
    return (outcome.fixed + 1) / (outcome.fixed + outcome.dismissed + 2);
}

export function isMuted(outcome: CheckOutcome | undefined): boolean {
    if (!outcome) return false;
    return outcome.fixed + outcome.dismissed >= MUTE_MIN_OUTCOMES && precisionOf(outcome) < MUTE_BELOW;
}

/** Outcomes in the working tree, or at `ref` for an independent review (trusted-state.ts). */
export function readOutcomes(cwd: string, ref?: string): Record<string, CheckOutcome> {
    if (!ref) return readJson(sharedFile(cwd, OUTCOMES_FILE)) ?? {};
    try { return JSON.parse(readStateFile(cwd, OUTCOMES_FILE, ref) ?? '{}'); } catch { return {}; }
}

export function recordOutcome(cwd: string, check: string, kind: keyof CheckOutcome): void {
    if (!assertOwnRepository(cwd)) return;
    try {
        const file = sharedFileToWrite(cwd, OUTCOMES_FILE);
        // Agents in several worktrees count into the same file.
        withFileLock(file, 'the check outcomes', () => {
            const outcomes = readOutcomes(cwd);
            const current = outcomes[check] ?? { fixed: 0, dismissed: 0 };
            writeJsonAtomic(file, { ...outcomes, [check]: { ...current, [kind]: current[kind] + 1 } });
        });
    } catch {
        // Learning is best-effort; a read-only checkout still reviews.
    }
    // The same outcome, counted for opt-in telemetry by the check's gate id only, and only if it is one of Rigour's own.
    countUsage(`finding_${kind}:${telemetryCheckId(gateOf(check))}`);
}

/** A check id's gate: `semantic-bugs` of `semantic-bugs: Credential header follows redirects`. */
function gateOf(check: string): string {
    return check.split(':')[0].trim();
}

/** Every check with an outcome, most dismissed first. */
export function checkPrecisions(cwd: string): CheckPrecision[] {
    return Object.entries(readOutcomes(cwd))
        .map(([check, outcome]) => ({ check, ...outcome, precision: precisionOf(outcome), muted: isMuted(outcome) }))
        .sort((a, b) => a.precision - b.precision);
}

/** Remember which check each reported finding key came from (most recent kept). */
export function rememberReported(cwd: string, entries: Array<{ key: string; check: string }>): void {
    if (entries.length === 0) return;
    const reported: Record<string, string> = readJson(localStatePath(cwd, REPORTED_FILE)) ?? {};
    for (const { key, check } of entries) {
        delete reported[key];
        reported[key] = check;
    }
    const kept = Object.entries(reported).slice(-MAX_REPORTED);
    writeJson(localStatePath(cwd, REPORTED_FILE), Object.fromEntries(kept));
}

export function reportedCheck(cwd: string, key: string): string | undefined {
    return (readJson(localStatePath(cwd, REPORTED_FILE)) as Record<string, string> | undefined)?.[key];
}

function readJson(file: string): any {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return undefined;
    }
}

function writeJson(file: string, value: unknown): void {
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
    } catch {
        // Learning is best-effort; a read-only checkout still reviews.
    }
}
