/**
 * How a panel agrees, as pure functions: when two judges wrote the same finding (agreement), which other findings may
 * share a cause and are worth asking about (mayShareCause), the minimum-cost one-to-one assignment (the Hungarian
 * algorithm), the grouping of every judge's items into findings, and the majority rule that decides a finding from every
 * judge's call. Deterministic: inputs sorted, ties broken on file, line and id. panel.ts runs the judges around it, and
 * same-cause.ts groups what they say shares a cause.
 */
import type { OpenItem } from './verdict.js';

export type Call = 'raised' | 'confirm' | 'refute' | 'unsure' | 'not asked';
export type PanelStatus = 'confirmed' | 'disputed' | 'dropped';

/** Two findings in one file this close may be about one place: judges name lines loosely. */
const LINE_WINDOW = 5;
/** Shared words at or above which two judges, quoting the same code, wrote the same finding. */
const AGREED_WORDS = 0.5;
const SAME_ID = 3;
/** Shared words that make two findings in different places worth asking about: alone, or beside a name of code both use. */
const ALIKE_WORDS = 0.3;
const ALIKE_WORDS_WITH_NAME = 0.1;
const STOP = new Set(['the', 'and', 'for', 'that', 'this', 'with', 'from', 'when', 'into', 'are', 'not', 'but', 'its', 'has', 'have', 'every', 'each', 'one', 'can']);

export const order = (a: OpenItem, b: OpenItem) => (a.file ?? '').localeCompare(b.file ?? '') || (a.line ?? 0) - (b.line ?? 0) || a.id.localeCompare(b.id);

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

/** The names of code two findings both use, in their words or their quotes. */
export function sharedNames(a: OpenItem, b: OpenItem): string[] {
    const [x, y] = [a, b].map(i => codeNames(`${i.issue} ${i.consequence ?? ''} ${i.quote ?? ''}`));
    return [...x].filter(name => y.has(name));
}

/** The same file, within LINE_WINDOW lines (or a line unknown). */
export const near = (a: OpenItem, b: OpenItem) => !!a.file && a.file === b.file && (a.line === undefined || b.line === undefined || Math.abs(a.line - b.line) <= LINE_WINDOW);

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
 * the same place in like words, else 0. Anything less sure is two findings until the judges say otherwise: a wrong match
 * here would confirm a bug only one judge saw and hide another. One id (the same words, class and file) outweighs any
 * wording: everything after this tells findings apart by id, so one id is never two findings.
 */
export function agreement(a: OpenItem, b: OpenItem): number {
    if (a.id === b.id) return SAME_ID;
    if (!near(a, b) || differentCode(a, b)) return 0;
    const text = textSimilarity(a, b);
    return text >= AGREED_WORDS ? text : 0;
}

/**
 * How much two findings look like one cause, 0 when they are not worth asking about. It decides only what the judges are
 * asked, never what is one finding: near each other in a file always, anywhere else on like words, or fewer beside a name
 * of code both use (a bug in a function, and the same bug seen from its caller).
 */
export function mayShareCause(a: OpenItem, b: OpenItem): number {
    const text = textSimilarity(a, b);
    const named = sharedNames(a, b).length > 0;
    const close = near(a, b);
    if (!close && text < (named ? ALIKE_WORDS_WITH_NAME : ALIKE_WORDS)) return 0;
    return text + (close ? 0.5 : 0) + (named ? 0.3 : 0) + (a.class === b.class ? 0.1 : 0);
}

/**
 * Minimum-cost assignment of rows to columns (Hungarian algorithm with potentials, O(n²m)).
 * `cost` is rows × columns with rows ≤ columns; returns the column of each row.
 */
function assign(cost: number[][]): number[] {
    const n = cost.length;
    const m = n ? cost[0].length : 0;
    const u = new Array<number>(n + 1).fill(0);
    const v = new Array<number>(m + 1).fill(0);
    const p = new Array<number>(m + 1).fill(0);
    const way = new Array<number>(m + 1).fill(0);
    for (let i = 1; i <= n; i++) {
        p[0] = i;
        let j0 = 0;
        const minv = new Array<number>(m + 1).fill(Infinity);
        const used = new Array<boolean>(m + 1).fill(false);
        do {
            used[j0] = true;
            const i0 = p[j0];
            let delta = Infinity;
            let j1 = 0;
            for (let j = 1; j <= m; j++) {
                if (used[j]) continue;
                const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
                if (cur < minv[j]) {
                    minv[j] = cur;
                    way[j] = j0;
                }
                if (minv[j] < delta) {
                    delta = minv[j];
                    j1 = j;
                }
            }
            for (let j = 0; j <= m; j++) {
                if (used[j]) {
                    u[p[j]] += delta;
                    v[j] -= delta;
                } else minv[j] -= delta;
            }
            j0 = j1;
        } while (p[j0] !== 0);
        do {
            const j1 = way[j0];
            p[j0] = p[j1];
            j0 = j1;
        } while (j0);
    }
    const column = new Array<number>(n).fill(-1);
    for (let j = 1; j <= m; j++) if (p[j]) column[p[j] - 1] = j - 1;
    return column;
}

/** One finding as the panel sees it: the item each judge who raised it wrote, in judge order. */
export interface Cluster {
    members: Array<{ judge: string; item: OpenItem }>;
}

/**
 * The judges' items grouped into findings, where they plainly wrote the same one (agreement). Judges are taken in order;
 * each judge's items are assigned one-to-one to the findings so far by the Hungarian algorithm (a finding scores as its
 * closest member), never first-fit. Whatever is left over is a finding of its own: a judge's own two are never one here.
 */
export function clusterItems(judges: string[], items: OpenItem[][]): Cluster[] {
    const clusters: Cluster[] = [];
    judges.forEach((judge, j) => {
        const mine = [...items[j]].sort(order);
        const open = [...clusters];
        const sims = mine.map(item => open.map(c => Math.max(...c.members.map(m => agreement(m.item, item)))));
        const placed = new Set<number>();
        if (mine.length && open.length) {
            const transpose = mine.length > open.length;
            const matrix = transpose ? open.map((_, k) => mine.map((__, i) => sims[i][k])) : sims;
            assign(matrix.map(row => row.map(s => 1 - s))).forEach((col, row) => {
                const [i, k] = transpose ? [col, row] : [row, col];
                if (!sims[i][k]) return;
                open[k].members.push({ judge, item: mine[i] });
                placed.add(i);
            });
        }
        mine.forEach((item, i) => {
            if (!placed.has(i)) clusters.push({ members: [{ judge, item }] });
        });
    });
    return clusters;
}

/**
 * Status from every judge's call. Confirmed: a strict majority raised it or confirmed it with
 * evidence. Dropped: more judges refuted it with evidence than supported it, and none is unsure.
 * Disputed otherwise. With two judges: both raised it, or the other confirmed it; refuted, disputed (one word
 * against another settles nothing: it never blocks, and a person sees it).
 */
export function statusOf(calls: Record<string, Call>, judges: number): PanelStatus {
    const values = Object.values(calls);
    const support = values.filter(c => c === 'raised' || c === 'confirm').length;
    const refuted = values.filter(c => c === 'refute').length;
    if (support > judges / 2) return 'confirmed';
    if (refuted > support && !values.includes('unsure') && !values.includes('not asked')) return 'dropped';
    return 'disputed';
}
