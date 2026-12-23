/**
 * The full reviewer's blocking findings as inline comments, in the shape the checks' findings have. What a person
 * already raised on the pull request is not repeated: their own comment is there.
 */
import type { OpenItem } from '@rigour-labs/core';
import type { ReportFinding, ReviewReport } from './review-post.js';

export type ReportItem = Pick<OpenItem, 'id' | 'kind' | 'class' | 'issue'> & Partial<OpenItem>;

/** What found it: a check, which finds the same thing the same way again, the reviewer's judges, or the single model pass. */
export type FindingSource = 'check' | 'reviewer' | 'model';

export function sourceOf(f: Pick<ReportFinding, 'id' | 'provenance'>): FindingSource {
    if (f.provenance === 'reviewer') return 'reviewer';
    // Diff tests run beside the model and never on GitHub: no answer from them there says nothing either.
    return f.provenance === 'deep-analysis' || f.id === 'diff-tests' ? 'model' : 'check';
}

export function reviewerFindings(report: ReviewReport): ReportFinding[] {
    const items = report.reviewer?.items ?? [];
    return items.filter(item => item.kind !== 'prior' && item.file && item.line).map(item => ({
        id: item.id, key: item.id, provenance: 'reviewer', severity: 'high',
        gate: item.reviewer ? `${item.class} (${item.reviewer})` : item.class,
        message: messageOf(item), file: item.file!, line: item.line!,
        ...(item.suggestion ? { suggestion: item.suggestion } : {}),
        ...(report.reviewer?.dismissable === undefined ? {} : { dismissable: report.reviewer.dismissable }),
    }));
}

/** What is wrong, then what it does and when, then the other places it was found. */
function messageOf(item: ReportItem): string {
    const places = (item.locations ?? []).map(l => `\`${l.file}${l.line ? `:${l.line}` : ''}\``);
    return [
        item.issue,
        ...(item.consequence ? ['', `**What happens:** ${item.consequence}${item.input ? ` (${item.input})` : ''}`] : []),
        ...(places.length ? ['', `Also at ${places.join(', ')}.`] : []),
    ].join('\n');
}
