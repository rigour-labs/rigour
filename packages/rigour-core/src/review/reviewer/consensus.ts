/** When two judges wrote the same finding (agreement), and how alike two items' words are. Deterministic, with no model to ask. */
import type { OpenItem } from './verdict.js';

/** Two findings in one file this close may be about one place: judges name lines loosely. */
const LINE_WINDOW = 5;
/** Shared words at or above which two judges, quoting the same code, wrote the same finding. */
const AGREED_WORDS = 0.5;
const SAME_ID = 3;
const STOP = new Set(['the', 'and', 'for', 'that', 'this', 'with', 'from', 'when', 'into', 'are', 'not', 'but', 'its', 'has', 'have', 'every', 'each', 'one', 'can']);

/** Shared words over all words (Jaccard) of two items' issue and consequence. */
export function textSimilarity(a: OpenItem, b: OpenItem): number {
    const wa = words(a);
    const wb = words(b);
    const shared = [...wa].filter(w => wb.has(w)).length;
    return wa.size + wb.size - shared ? shared / (wa.size + wb.size - shared) : 0;
}

function words(item: OpenItem): Set<string> {
    const text = `${item.issue} ${item.consequence ?? ''}`.toLowerCase();
    return new Set((text.match(/[a-z_][a-z0-9_]{2,}/g) ?? []).filter(w => !STOP.has(w)));
}

/** The names of code a text uses: in backticks, called, camelCase, PascalCase or snake_case; lower case. */
function codeNames(text: string): Set<string> {
    const ticked = [...text.matchAll(/`([^`]+)`/g)].flatMap(m => m[1].match(/[A-Za-z_]\w+/g) ?? []);
    const written = text.match(/\b(?:[A-Za-z_]\w+(?=\()|[A-Za-z][a-z0-9]*[A-Z]\w*|[A-Za-z0-9]+_\w+)/g) ?? [];
    return new Set([...ticked, ...written].map(name => name.toLowerCase()));
}

const missing = (from: Set<string>, names: Set<string>) => [...names].some(name => !from.has(name));

/** The same file, within LINE_WINDOW lines (or a line unknown). */
const near = (a: OpenItem, b: OpenItem) => !!a.file && a.file === b.file && (a.line === undefined || b.line === undefined || Math.abs(a.line - b.line) <= LINE_WINDOW);

/**
 * Whether two findings are plainly about different code: each names code the other does not ("`pageSize` is not checked",
 * "`sortBy` is not checked"), or their quotes have no line in common. Like words then say only that the bugs are alike.
 */
function differentCode(a: OpenItem, b: OpenItem): boolean {
    const [x, y] = [a, b].map(i => codeNames(`${i.issue} ${i.consequence ?? ''}`));
    if (missing(x, y) && missing(y, x)) return true;
    if (!a.quote?.trim() || !b.quote?.trim()) return false;
    const [p, q] = [a.quote, b.quote].map(quote => quote.split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean));
    return !p.some(line => q.some(other => line.includes(other) || other.includes(line)));
}

/**
 * How surely two judges wrote the same finding, with no model to ask: the share of words when they quote the same code at
 * the same place in like words, else 0. Anything less sure is two findings: a wrong match
 * here would hide a bug only one of them saw. One id (the same words, class and file) outweighs any
 * wording: everything after this tells findings apart by id, so one id is never two findings.
 */
export function agreement(a: OpenItem, b: OpenItem): number {
    if (a.id === b.id) return SAME_ID;
    if (!near(a, b) || differentCode(a, b)) return 0;
    const text = textSimilarity(a, b);
    return text >= AGREED_WORDS ? text : 0;
}
