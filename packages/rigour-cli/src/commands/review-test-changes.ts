import { testChangeText, type TestComparison, type ThreadEvent } from '@rigour-labs/core';

/** Keep the whole evidence in JSON; bound what is posted and kept in the branch thread. */
export function testChangeLines(result?: TestComparison): string[] {
    if (!result) return [];
    const safe = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').slice(0, 500);
    const lines = result.changes.slice(0, 12).map(c => safe(testChangeText(c)));
    if (result.changes.length > 12) lines.push((result.changes.length - 12) + ' more in the JSON report');
    if (result.incomplete.length) lines.push('Incomplete comparison · ' + safe(result.incomplete.slice(0, 4).join(', ')) + ' (' + result.incomplete.length + ' paths)');
    return lines;
}

/**
 * The test-change block before a review's output. CI and the GitHub summary list every change; a person's view lists
 * them once, as points to fix or notes (review-human.ts), so here it says only that the comparison was incomplete.
 */
export function testChangesBlock(result: TestComparison | undefined, machine: boolean): string[] {
    const lines = testChangeLines(result).filter(line => machine || line.startsWith('Incomplete comparison'));
    return lines.length ? [machine ? 'Test changes (advisory)' : 'Test changes', ...lines.map(line => '    ' + line)] : [];
}

export function testChangeSummary(result?: TestComparison): string {
    if (!result) return 'No supported test files in this comparison';
    const counts = { skipped: 0, focused: 0, removed: 0, 'possibly-moved': 0 };
    const words: Record<string, string> = { removed: 'unmatched', 'possibly-moved': 'possibly moved' };
    for (const change of result.changes) counts[change.change]++;
    const parts = Object.entries(counts).filter(([, count]) => count > 0)
        .map(([kind, count]) => count + ' ' + (words[kind] ?? kind));
    if (result.incomplete.length) parts.push('Incomplete comparison');
    return parts.join(' · ') || 'No test changes reported';
}

export function recordedTestChanges(events: ThreadEvent[]) {
    const seen = new Set<string>();
    return events.flatMap(e => {
        if (e.kind !== 'test-comparison' || typeof e.head !== 'string' || typeof e.base !== 'string' || !Array.isArray(e.lines)) return [];
        const key = JSON.stringify([e.branch, e.head, e.base, e.independent, e.summary, e.lines]);
        if (seen.has(key)) return []; // Concurrent runs can record identical evidence.
        seen.add(key);
        return [{ summary: typeof e.summary === 'string' ? e.summary : undefined, at: e.at, head: e.head, base: e.base, independent: e.independent === true, lines: e.lines.filter((v): v is string => typeof v === 'string') }];
    });
}
