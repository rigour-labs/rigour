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
 * reported again (.rigour/dismissed.json, meant to be committed). Only a
 * person's counts: one the team has, or one a person made here (person/counted.ts). An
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
import { writeJsonAtomic } from '../utils/file-lock.js';
import { sharedFile, sharedFileToWrite } from '../utils/shared-files.js';
import { countedKeys } from '../person/counted.js';
import { recordDecision, recordDecisions, type Decision } from '../person/decisions.js';
import { teamText } from '../person/team-base.js';
import { personOf } from '../utils/person.js';
import { stableKeyMaterial } from './finding-identity.js';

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

/**
 * The same finding across runs and pushes: gate, file and what the finding is about, never where it is. Built from its
 * `keyDetails` (its subject, when the check or finding-identity.ts set one) or its message, without line references,
 * counts or percentages (finding-identity.ts), so an edit above it or a growing count keeps the key. A finding whose
 * material has none of those keeps the key it always had.
 */
export function findingKey(failure: Failure): string {
    return keyOf(failure, stableKeyMaterial(failure.keyDetails ?? failure.details));
}

/**
 * The key a finding had before keys left out lines and counts: its message as the check wrote it (or the material a
 * check keyed it on then, `legacyKeyDetails`). Dismissals recorded with it still hold (isDismissed).
 */
export function legacyFindingKey(failure: Failure): string {
    return keyOf(failure, failure.legacyKeyDetails ?? failure.details);
}

/** A finding's key and, when it differs, its legacy key: either one in .rigour/dismissed.json dismisses it. */
export function findingKeys(failure: Failure): string[] {
    const key = findingKey(failure);
    const legacy = legacyFindingKey(failure);
    return legacy === key ? [key] : [key, legacy];
}

function isDismissed(dismissed: Set<string>, failure: Failure): boolean {
    return findingKeys(failure).some(key => dismissed.has(key));
}

function keyOf(failure: Failure, material: string): string {
    return crypto.createHash('sha256').update(`${failure.id}\u0000${failure.files?.[0] ?? ''}\u0000${material}`).digest('hex').slice(0, 16);
}

export interface QuietSplit {
    speaking: Failure[];
    advisory: Failure[];
    /** Advisory findings from checks this repository keeps dismissing (check-outcomes.ts); counted, not listed. */
    muted: number;
    dismissed: number;
    /** Which gates the dismissed findings came from: where Rigour is wrong for this team. */
    dismissedByGate: Record<string, number>;
    /** Dismissed findings matched only by the key they had before (legacyFindingKey), with the key they have now. */
    legacyDismissals: Array<{ legacy: string; key: string }>;
}

/** `trustedRef`: read dismissals and outcomes as of that commit, not as the change left them. */
export function quietSplit(cwd: string, findings: Failure[], includeHeuristics = false, trustedRef?: string): QuietSplit {
    const dismissed = dismissedKeys(cwd, trustedRef);
    const outcomes = readOutcomes(cwd, trustedRef);
    const split: QuietSplit = { speaking: [], advisory: [], muted: 0, dismissed: 0, dismissedByGate: {}, legacyDismissals: [] };
    for (const finding of findings) {
        if (isDismissed(dismissed, finding)) {
            const key = findingKey(finding);
            if (!dismissed.has(key)) split.legacyDismissals.push({ legacy: legacyFindingKey(finding), key });
            split.dismissed++;
            split.dismissedByGate[finding.id] = (split.dismissedByGate[finding.id] ?? 0) + 1;
        }
        else if (includeHeuristics || mustFix(finding)) split.speaking.push(finding);
        else if (isMuted(outcomes[checkId(finding)])) split.muted++;
        else split.advisory.push(finding);
    }
    return split;
}

function keysIn(text: string | null | undefined): string[] {
    try {
        const parsed = JSON.parse(text ?? '');
        return Array.isArray(parsed?.entries) ? parsed.entries.map((e: any) => e?.key).filter((k: unknown): k is string => typeof k === 'string') : [];
    } catch {
        return [];
    }
}

/** The findings dismissed: at `ref` as that commit has them; in a working tree, those the team has and those a person dismissed here. */
export function dismissedKeys(cwd: string, ref?: string): Set<string> {
    const present = keysIn(readStateFile(cwd, DISMISSED_FILE, ref));
    return ref ? new Set(present) : countedKeys(cwd, 'dismissals', 'dismissal', present, () => keysIn(teamText(cwd, DISMISSED_FILE)));
}

/** Dismissals written here that do not count: nobody is on record for them (person/counted.ts). */
export function uncountedDismissals(cwd: string): string[] {
    const counted = dismissedKeys(cwd);
    return keysIn(readStateFile(cwd, DISMISSED_FILE)).filter(key => !counted.has(key));
}

/**
 * Carry dismissals recorded under a finding's legacy key over to its key today, keeping each one's reason, time and
 * check: the legacy key named the line, so it stops matching the first time code above the finding moves, and the key
 * it has now does not. Returns how many were added; .rigour/dismissed.json is rewritten only then.
 */
export function upgradeDismissals(cwd: string, pairs: Array<{ legacy: string; key: string }>): number {
    if (pairs.length === 0 || !assertOwnRepository(cwd)) return 0;
    const file = sharedFile(cwd, DISMISSED_FILE);
    let entries: Array<{ key: string; reason: string; at: string; check?: string; legacyKey?: string }>;
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!Array.isArray(parsed?.entries)) return 0;
        entries = parsed.entries;
    } catch {
        return 0;
    }
    let added = 0;
    for (const { legacy, key } of pairs) {
        const old = entries.find(e => e?.key === legacy);
        if (!old || entries.some(e => e?.key === key)) continue;
        entries.push({ ...old, key, legacyKey: legacy });
        added++;
    }
    if (added) {
        writeJsonAtomic(file, { version: 1, entries });
        // The same decision under the finding's key today, so it counts as the old one did.
        const counted = dismissedKeys(cwd);
        recordDecisions(cwd, pairs.filter(p => counted.has(p.legacy)).map(p => ({ kind: 'dismissal', key: p.key, answer: 'yes', by: 'there before', via: 'upgrade' })));
    }
    return added;
}

/** Record "not a bug" for a finding key; idempotent. The caller has made sure a person is deciding. */
export function dismissFinding(cwd: string, key: string, reason: string, via: Decision['via'] = 'terminal'): boolean {
    if (!/^[0-9a-f]{16}$/.test(key) || !assertOwnRepository(cwd)) return false;
    dismissedKeys(cwd); // what was there before is taken stock of before this one is added
    recordDecision(cwd, { kind: 'dismissal', key, answer: 'yes', by: personOf(cwd), via, note: reason.trim() });
    const file = sharedFile(cwd, DISMISSED_FILE);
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
    entries.push({ key, reason: reason.trim(), at: new Date().toISOString(), ...(check ? { check } : {}) });
    if (check) recordOutcome(cwd, check, 'dismissed');
    writeJsonAtomic(sharedFileToWrite(cwd, DISMISSED_FILE), { version: 1, entries });
    return true;
}
