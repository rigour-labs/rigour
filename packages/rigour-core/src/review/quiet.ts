/**
 * Quiet by default: a review speaks only when it can prove the defect.
 *
 * Proven findings come from rules that trace the defect itself: a value
 * followed from where it enters to where it does harm (semantic bugs and the
 * rules learned from fixes), an import that resolves to nothing, a secret in
 * the source, a model finding grounded in code it read (only when a model was
 * asked for), a function that behaves differently before and after.
 * Heuristics (size, complexity, patterns that guess at intent) are advisory:
 * returned for whoever asks, never deciding a verdict, never posted, never
 * blocking. A team that wants them back sets review.include_heuristics.
 *
 * A finding a person judged "not a bug" is dismissed by its key and never
 * reported again (.rigour/dismissed.json, meant to be committed). An
 * independent review reads it from the base (trusted-state.ts), so a change
 * cannot dismiss its own findings.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Failure } from '../types/index.js';
import { checkId, isMuted, readOutcomes, recordOutcome, reportedCheck } from './check-outcomes.js';
import { readStateFile } from './trusted-state.js';
import { assertOwnRepository } from '../utils/profile.js';
import { sharedStateDir } from '../utils/local-state.js';

const PROVEN_GATES = new Set(['compiled-lesson', 'semantic-bugs', 'hallucinated-imports', 'security-patterns', 'deep-analysis', 'diff-tests', 'unused-export', 'orphan-file', 'offset-paging', 'unbounded-window', 'duplicate-function', 'partial-fix', 'partial-wiring', 'migration-order',
    'duplicate-null-filter', 'nullable-filtered-column', 'optional-always-supplied', 'write-only-property', 'typed-checks-unavailable',
    'goal-scope', 'goal-done-when']);
export const DISMISSED_FILE = path.join('.rigour', 'dismissed.json');

export function isProven(failure: Failure): boolean {
    return PROVEN_GATES.has(failure.id);
}

/**
 * What a change must fix. A finding whose rule set its `certainty` blocks only when it is proven. Otherwise, the
 * gate-level rule: a proven gate's finding, a critical one, or a high one the semantic engine verified or a security
 * gate found. Never one the team keeps as a note (`advisory`, from a check's `block: false`). The one rule behind the review's verdict, the stop hook and
 * the push gate, so the three never disagree about the same finding.
 */
export function mustFix(failure: Failure): boolean {
    if (failure.advisory) return false;
    // A rule that says how sure it is decides: only a proven finding blocks, whatever its gate or severity.
    if (failure.certainty) return failure.certainty === 'proven';
    const severity = failure.severity ?? 'medium';
    return isProven(failure) || severity === 'critical' || (severity === 'high' && (failure.verified === true || failure.provenance === 'security'));
}

/**
 * The severity a person is shown. A finding that blocks keeps its own. A security finding that does not block is shown
 * at most high: "critical" is kept for what blocks. Any other finding is a guess at intent (a heuristic) and is shown at
 * most medium: "high" means an impact Rigour stands behind, not a pattern's label for one.
 */
export function shownSeverity(failure: Failure): NonNullable<Failure['severity']> {
    const severity = failure.severity ?? 'medium';
    if (mustFix(failure)) return severity;
    if (failure.provenance === 'security') return severity === 'critical' ? 'high' : severity;
    return severity === 'critical' || severity === 'high' ? 'medium' : severity;
}

/** The same finding across runs and pushes: gate, file and message, never the line (lines move). */
export function findingKey(failure: Failure): string {
    return crypto.createHash('sha256').update(`${failure.id}\u0000${failure.files?.[0] ?? ''}\u0000${failure.keyDetails ?? failure.details}`).digest('hex').slice(0, 16);
}

export interface QuietSplit {
    speaking: Failure[];
    advisory: Failure[];
    /** Advisory findings from checks this repository keeps dismissing (check-outcomes.ts); counted, not listed. */
    muted: number;
    dismissed: number;
    /** Which gates the dismissed findings came from: where Rigour is wrong for this team. */
    dismissedByGate: Record<string, number>;
}

/** `trustedRef`: read dismissals and outcomes as of that commit, not as the change left them. */
export function quietSplit(cwd: string, findings: Failure[], includeHeuristics = false, trustedRef?: string): QuietSplit {
    const dismissed = dismissedKeys(cwd, trustedRef);
    const outcomes = readOutcomes(cwd, trustedRef);
    const split: QuietSplit = { speaking: [], advisory: [], muted: 0, dismissed: 0, dismissedByGate: {} };
    for (const finding of findings) {
        if (dismissed.has(findingKey(finding))) {
            split.dismissed++;
            split.dismissedByGate[finding.id] = (split.dismissedByGate[finding.id] ?? 0) + 1;
        }
        else if (includeHeuristics || mustFix(finding)) split.speaking.push(finding);
        else if (isMuted(outcomes[checkId(finding)])) split.muted++;
        else split.advisory.push(finding);
    }
    return split;
}

export function dismissedKeys(cwd: string, ref?: string): Set<string> {
    try {
        const parsed = JSON.parse(readStateFile(cwd, DISMISSED_FILE, ref) ?? '');
        return new Set(Array.isArray(parsed?.entries) ? parsed.entries.map((e: any) => e?.key).filter((k: unknown) => typeof k === 'string') : []);
    } catch {
        return new Set();
    }
}

/** Record "not a bug" for a finding key; idempotent. */
export function dismissFinding(cwd: string, key: string, reason: string, at = new Date().toISOString()): boolean {
    if (!/^[0-9a-f]{16}$/.test(key) || !assertOwnRepository(cwd)) return false;
    const file = path.join(cwd, DISMISSED_FILE);
    let entries: Array<{ key: string; reason: string; at: string; check?: string }> = [];
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (Array.isArray(parsed?.entries)) entries = parsed.entries;
    } catch {
        // First dismissal in this repository.
    }
    if (entries.some(e => e.key === key)) return true;
    // The check this key came from (remembered when review reported it) feeds its precision.
    const check = reportedCheck(cwd, key);
    entries.push({ key, reason: reason.trim(), at, ...(check ? { check } : {}) });
    if (check) recordOutcome(cwd, check, 'dismissed');
    sharedStateDir(cwd);
    fs.writeFileSync(file, JSON.stringify({ version: 1, entries }, null, 2) + '\n');
    return true;
}
