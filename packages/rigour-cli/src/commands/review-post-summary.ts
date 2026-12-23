/** The one summary comment `rigour review-post` keeps on a pull request: the verdict, the counts and what was not looked at. */
import { readinessMarkdown, recordLines } from '@rigour-labs/core';
import type { ReportReceipt, ReviewReport } from './review-post.js';
import { withoutMentions } from './review-post-mentions.js';
import { testChangeLines } from './review-test-changes.js';

export const SUMMARY_MARKER = '<!-- rigour:summary -->';
const RECEIPT_LISTED = 5;

/**
 * The summary comment: file names, lessons and review items in it come from the pull request, so it notifies nobody
 * either. `rest`: where the job keeps what is not on a line.
 */
export function summaryBody(report: ReviewReport, total: number, inline: number, alreadyPosted: number, rest = 'the job summary'): string {
    const deep = report.deep;
    const lines = [
        SUMMARY_MARKER,
        `### Rigour review: ${report.status}`,
        '',
        total === 0 ? 'No findings on the lines this PR changes.' : findingsLine(total, inline, alreadyPosted, rest, report.check_run),
    ];
    const tests = testChangeLines(report.test_changes);
    if (tests.length) lines.push('', '**Test changes (advisory)**', '', ...tests.map(line => '    ' + line));
    if (report.readiness) lines.push('', ...readinessMarkdown(report.readiness));
    if (report.context_findings?.length) lines.push('', `${report.context_findings.length} note(s) elsewhere in changed files (not blocking).`);
    if (report.receipt && report.receipt.functions > 0) lines.push('', ...receiptLines(report.receipt, rest));
    if (report.reviewer?.record) lines.push('', ...recordLines(report.reviewer.record));
    if (report.dismissed) lines.push('', `${report.dismissed} finding(s) on changed lines were dismissed as not a bug (.rigour/dismissed.json).`);
    if (report.control_files_changed?.length) {
        lines.push('', `⚠️ This PR edits Rigour's own settings: ${report.control_files_changed.map(f => `\`${f}\``).join(', ')}. Review them like code.`);
    }
    if (deep?.router) {
        lines.push('', `Model review: ${deep.router.routed} of ${deep.router.functions} changed function(s) by risk`
            + `${deep.router.already_reviewed ? `; ${deep.router.already_reviewed} already reviewed before the PR` : ''}.`);
    }
    if (deep?.model) lines.push(`Model: \`${deep.model}\`${typeof deep.cost_usd === 'number' ? ` · cost $${deep.cost_usd.toFixed(3)}` : ''}.`);
    return withoutMentions(lines.join('\n'));
}

function findingsLine(total: number, inline: number, alreadyPosted: number, where: string, run: ReviewReport['check_run']): string {
    if (!run) return `${total} finding(s) on changed lines; ${inline} posted inline now${alreadyPosted ? `, ${alreadyPosted} posted on an earlier push` : ''}. The rest are in ${where}.`;
    if (run.error) return `${total} finding(s) on changed lines. The check run did not post (${run.error}).`;
    const rest = total - run.annotated;
    return `${total} finding(s) on changed lines, annotated on the check run **${run.name}**${rest > 0 ? ` (${run.annotated} annotated; ${rest} more not annotated)` : ''}.`;
}

/** Link to immutable revisions only for a clean checkout. A deleted test has only a base location. */
export function revisionLinks(report: ReviewReport, repo: string): string {
    const revisions = report.test_changes?.revisions;
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !revisions) return '';
    const links: string[] = [];
    for (const [i, change] of (report.test_changes?.changes ?? []).slice(0, 12).entries()) {
        for (const side of ['before', 'after'] as const) {
            const location = change[side];
            const sha = side === 'before' ? revisions.base : revisions.head;
            if (!location || !sha || !/^[a-f0-9]{40,64}$/.test(sha)) continue;
            const file = location.file.split('/').map(part => encodeURIComponent(part).replace(/[()]/g, c => c === '(' ? '%28' : '%29')).join('/');
            links.push('[' + (i + 1) + ' ' + side + '](/' + repo + '/blob/' + sha + '/' + file + '#L' + location.line + ')');
        }
    }
    return links.length ? '\n\nTest evidence · ' + links.join(' · ') : '';
}

/** What was known about the changed functions before any model looked: reviewed, changed since, low risk, not covered. */
function receiptLines(r: ReportReceipt, rest: string): string[] {
    const counts = [
        `${r.functions} changed function${r.functions === 1 ? '' : 's'}`,
        `${r.reviewed} reviewed before this PR`,
        ...(r.changed_since_review ? [`${r.changed_since_review} changed after review`] : []),
        `${r.low_risk} low risk`,
        `**${r.not_covered.length} not covered**`,
    ];
    const lines = [`**Quality receipt:** ${counts.join(' · ')}`];
    if (r.set_aside) lines.push(`${r.set_aside} review(s) recorded by agents were not counted: this check is independent.`);
    for (const gap of r.not_covered.slice(0, RECEIPT_LISTED)) {
        const why = gap.lesson ? `matches a team lesson: ${gap.lesson}` : gap.changed_since_review ? 'changed after its review' : 'risky, not reviewed';
        lines.push(`- \`${gap.function}\` in \`${gap.file}:${gap.line}\`: ${why}`);
    }
    if (r.not_covered.length > RECEIPT_LISTED) lines.push(`- …and ${r.not_covered.length - RECEIPT_LISTED} more in ${rest}.`);
    return lines;
}
