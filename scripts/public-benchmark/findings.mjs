// What of a review counts as a finding, and what of it means the review cannot be scored.
import path from 'path';

/** Should-fixes `rigour review --reviewer` prints before it folds the rest into a count (review-reviewer.ts ADVISORY_SHOWN). */
const SHOULD_FIX_SHOWN = 5;

/**
 * What a person sees from `rigour review --reviewer`, as candidates: the checks' findings and the reviewer's open
 * items (both block), its first should-fixes and its review points. What it only counts (notes, disputed, unverified)
 * is not a finding it reports.
 */
export function findingsOf(checks, reviewer) {
    const said = (tier, item) => ({
        tier, path: item.file ?? null, line: item.line ?? null,
        text: [`${item.file ? `${item.file}${item.line ? `:${item.line}` : ''}: ` : ''}${item.issue}`, item.input && `Input: ${item.input}`, item.consequence && `Consequence: ${item.consequence}`, item.suggestion && `Change: ${item.suggestion}`].filter(Boolean).join('\n'),
    });
    return [
        ...checks.map(f => said('check', { file: f.files?.[0], line: f.line, issue: [f.title, f.details].filter(Boolean).join('. ') })),
        ...reviewer.items.map(item => said('blocking', item)),
        ...reviewer.advisory.slice(0, SHOULD_FIX_SHOWN).map(item => said('should-fix', item)),
        ...(reviewer.reviewPoints ?? []).map(item => said('review point', item)),
    ];
}

/** The findings that would stop a push. */
export const blocks = finding => finding.tier === 'check' || finding.tier === 'blocking';

/** Files a judge opened that hold answers or another review: this benchmark's clone, or the work folder outside the checkout. */
export function peeked(verdict, checkout, offLimits) {
    const inside = (dir, file) => file === dir || file.startsWith(dir + path.sep);
    const targets = (verdict?.reviewers ?? []).flatMap(r => r.trace?.calls ?? []).map(call => call.target).filter(target => path.isAbsolute(target)).map(target => path.normalize(target));
    return targets.filter(target => !inside(checkout, target) && offLimits.some(dir => inside(dir, target)));
}
