/**
 * The notes in a run's report: findings the run marked as notes (advice `rigour review` would not block either, and a
 * gate's own notes), else, in a report from before that mark, findings of a check whose summary says NOTE. Listed with
 * the run, never deciding it; every reader of a report shows them the same way.
 */
import type { Failure, Report } from '../types/index.js';
import { unjudgedSummary } from '../gates/write-contract/unjudged.js';

export function reportNotes(report: Pick<Report, 'summary' | 'failures'>): Failure[] {
    return report.failures.filter(failure => failure.note ?? report.summary?.[failure.id] === 'NOTE');
}

/** The gates whose findings decide the run: every gate with a finding, except those whose findings are notes. */
export function blockingGates(report: Pick<Report, 'summary' | 'failures'>): string[] {
    const notes = new Set(reportNotes(report));
    return [...new Set(report.failures.filter(failure => !notes.has(failure)).map(failure => failure.id))];
}

/** A note as one line: where it is, then what it says. */
export function noteLine(note: Failure): string {
    const where = note.files?.[0] ? `${note.files[0]}${note.line ? `:${note.line}` : ''}: ` : '';
    return `${where}${note.details}`;
}

/**
 * What a check saw and could not judge, or that it did not apply, one line per check (`write contract: 1 write not
 * judged: rows built elsewhere`, `write contract: no migrations found`).
 */
export function unjudgedLines(report: Pick<Report, 'unjudged' | 'inapplicable'>): string[] {
    const name = (check: string) => check.replace(/-/g, ' ');
    return [
        ...Object.entries(report.inapplicable ?? {}).map(([check, reason]) => `${name(check)}: ${reason}`),
        // A check that did not apply says so instead of listing the writes it saw.
        ...Object.entries(report.unjudged ?? {}).filter(([check, writes]) => writes.length > 0 && !report.inapplicable?.[check]).map(([check, writes]) => `${name(check)}: ${unjudgedSummary(writes)}`),
    ];
}
