/**
 * Which check each finding came from, by the check's id as the report's summary names it: a gate's id, the
 * review's own check that produced it, or `goal`. A finding is matched through its key, or its legacy key (the
 * message as the check wrote it, which a copy made on the way keeps: a finding re-anchored to a changed line, one
 * violation of a grouped finding, one keyed on its line's code), so the copy still finds its check; when checks
 * produced the same finding, it counts for each of them. What cannot be tied to a check is counted under its own rule
 * id, which the summary may not name.
 */
import { gateOf } from '../gates/runner.js';
import type { Failure } from '../types/index.js';
import { findingKey, legacyFindingKey } from './quiet.js';

export function checksOf(produced: Failure[], owner: Map<Failure, string>): (finding: Failure) => string[] {
    const checkOf = (f: Failure) => owner.get(f) ?? gateOf(f) ?? f.id;
    const byKey = new Map<string, Set<string>>();
    const add = (key: string, check: string) => byKey.set(key, (byKey.get(key) ?? new Set<string>()).add(check));
    for (const f of produced) {
        add(findingKey(f), checkOf(f));
        add(`legacy:${legacyFindingKey(f)}`, checkOf(f));
    }
    return f => [...(byKey.get(findingKey(f)) ?? byKey.get(`legacy:${legacyFindingKey(f)}`) ?? [checkOf(f)])];
}

export function blockingByCheck(blocking: Failure[], checks: (finding: Failure) => string[]): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const f of blocking) for (const check of checks(f)) counts[check] = (counts[check] ?? 0) + 1;
    return counts;
}
