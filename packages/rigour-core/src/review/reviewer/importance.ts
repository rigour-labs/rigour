/**
 * The order should-fixes are shown in. A person sees the first few in full and the rest as a count, so in the order the
 * judge wrote them a wrong result could be folded away behind five remarks on comments. What a colleague asked for comes
 * first, then whatever gives a wrong outcome, then what costs, then what is only untidy.
 */
import type { OpenItem } from './verdict.js';

const ASKED = 0;
const WRONG_OUTCOME = 1;
const RANK = new Map([['production-cost', 2], ['duplication', 3], ['helper-bypass', 3], ['dead-code', 3], ['stale-claim', 3]]);

/** A class not listed (a team's rule or lesson, a goal not met, a name a judge made up) ranks as a wrong outcome: an unknown one is never the reason a finding is hidden. */
const rank = (item: OpenItem) => (item.kind === 'prior' ? ASKED : RANK.get(item.class) ?? WRONG_OUTCOME);

/** A new list, most important first; the judge's own order is kept among equals. */
export function mostImportantFirst(items: OpenItem[]): OpenItem[] {
    return [...items].sort((a, b) => rank(a) - rank(b));
}
