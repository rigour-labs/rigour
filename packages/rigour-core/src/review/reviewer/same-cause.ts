/**
 * Which findings share a cause, as the panel's judges say (panel.ts asks and decides each finding first).
 *
 * The score only suggests: beside each finding a judge is asked about, it lists the others that may share its cause. The
 * judge answers in the same call, with the code of that cause quoted. Its word counts as every other does: a listed
 * finding, a quote Rigour finds, in a file of one of the two or naming what both name, and no refutation by that judge of
 * either one. Two findings are one only when a strict majority of the judges say so; one judge's word never joins
 * anything, and a judge that wrote two findings has already said they are two.
 *
 * A group takes nothing away. The strongest finding is the one shown; the others stay on it whole, with their place and
 * words. Each judge counts once: a group is raised by everyone who raised any of it.
 */
import { mayShareCause, order, sharedNames, statusOf, type Call } from './consensus.js';
import type { Answer, PanelItem } from './panel.js';
import type { OpenItem } from './verdict.js';

/** Another finding of the review, as a judge is shown it. */
export type Related = Pick<OpenItem, 'id' | 'class' | 'file' | 'line' | 'issue' | 'consequence' | 'quote'>;
/** A judge's word that two findings share a cause, with the code of it. */
export interface SharedCause { id: string; evidence?: string; quote?: string }

/** Findings listed beside one a judge is asked about, at most: the likeliest. */
const MAX_RELATED = 3;

const pairKey = (a: PanelItem, b: PanelItem) => [a.item.id, b.item.id].sort().join(' ');
const raisedBySame = (a: PanelItem, b: PanelItem) => a.judges.some(judge => b.judges.includes(judge));

/** The pairs of findings that may share a cause, what each judge is shown of them, and what the judges said. */
export class SameCause {
    private readonly offered = new Map<string, { a: PanelItem; b: PanelItem; votes: Set<string> }>();
    private readonly related = new Map<PanelItem, PanelItem[]>();

    /** `asked`: the findings a cross-examination is about. `settled`: the ones confirmed already, which one of those may repeat. */
    constructor(asked: PanelItem[], settled: PanelItem[]) {
        const all = [...asked, ...settled];
        const pairs = asked.flatMap((a, i) => all.slice(i + 1).filter(b => !raisedBySame(a, b)).map(b => ({ a, b, score: mayShareCause(a.item, b.item) })))
            .filter(p => p.score > 0).sort((x, y) => y.score - x.score || order(x.a.item, y.a.item) || order(x.b.item, y.b.item));
        // Listed under both or under neither: with two judges, each is asked about one of the two.
        for (const { a, b } of pairs) {
            if (this.listed(a).length >= MAX_RELATED || this.listed(b).length >= MAX_RELATED) continue;
            this.related.set(a, [...this.listed(a), b]).set(b, [...this.listed(b), a]);
            this.offered.set(pairKey(a, b), { a, b, votes: new Set() });
        }
    }

    private listed(d: PanelItem): PanelItem[] {
        return this.related.get(d) ?? [];
    }

    /** A finding as a judge is asked about it: with the others that may share its cause, when there are any. */
    question(d: PanelItem): OpenItem & { may_share_cause_with?: Related[] } {
        const related = this.listed(d).map(({ item: { id, class: cls, file, line, issue, consequence, quote } }) => ({ id, class: cls, file, line, issue, consequence, quote }));
        return related.length ? { ...d.item, may_share_cause_with: related } : d.item;
    }

    /** Takes `judge`'s word on the finding it answered about; returns what of it counts, for the record. */
    hear(judge: string, d: PanelItem, answer: Answer, evidenced: (answer: Answer) => boolean): SharedCause[] {
        if (answer.call === 'refute') return []; // not real, and the same bug as a real one: it says nothing
        return (answer.same_cause ?? []).filter(said => {
            const other = this.listed(d).find(o => o.item.id === said.id);
            if (!other || !evidenced({ ...answer, evidence: said.evidence, quote: said.quote }) || !aboutBoth(said, d.item, other.item)) return false;
            this.offered.get(pairKey(d, other))!.votes.add(judge);
            return true;
        });
    }

    /** The findings, those a majority of `judges` said share a cause as one. Call it once every answer is in. */
    group(decided: PanelItem[], judges: string[]): PanelItem[] {
        const refuted = (d: PanelItem, judge: string) => d.calls[judge] === 'refute';
        const said = [...this.offered.values()].map(p => ({ ...p, votes: [...p.votes].filter(judge => !refuted(p.a, judge) && !refuted(p.b, judge)).length }));
        const one = said.filter(p => p.votes > judges.length / 2).sort((x, y) => y.votes - x.votes || order(x.a.item, y.a.item) || order(x.b.item, y.b.item));
        const two = new Set(said.filter(p => p.votes <= judges.length / 2).map(p => pairKey(p.a, p.b)));
        const groupOf = new Map(decided.map(d => [d, [d]]));
        for (const { a, b } of one) {
            const [x, y] = [groupOf.get(a)!, groupOf.get(b)!];
            // Never through a third: two findings the judges were asked about and did not call one stay apart.
            if (x === y || x.some(p => y.some(q => two.has(pairKey(p, q))))) continue;
            x.push(...y);
            for (const d of y) groupOf.set(d, x);
        }
        return [...new Set(groupOf.values())].map(findings => (findings.length > 1 ? asOne(findings, judges) : findings[0]));
    }
}

/** The quoted cause is in a file one of the two findings is in, or names code both name: else it says nothing about them. */
function aboutBoth(said: SharedCause, a: OpenItem, b: OpenItem): boolean {
    if ([a.file, b.file].some(file => file && said.evidence?.includes(`${file}:`))) return true;
    const quoted: string[] = said.quote?.toLowerCase().match(/\w+/g) ?? [];
    return sharedNames(a, b).some(name => quoted.includes(name));
}

/** The strongest first: its status, then who supports it less who refutes it, then its place. */
function strongestFirst(x: PanelItem, y: PanelItem): number {
    const rank = { confirmed: 2, disputed: 1, dropped: 0 };
    const support = (d: PanelItem) => Object.values(d.calls).reduce((sum, call) => sum + (call === 'raised' || call === 'confirm' ? 1 : call === 'refute' ? -1 : 0), 0);
    return rank[y.status] - rank[x.status] || support(y) - support(x) || order(x.item, y.item);
}

/** One judge's call on a group: it raised any of it, else what it answered, unsure when it confirmed one and refuted another. */
function oneCall(calls: Call[]): Call {
    if (calls.includes('raised')) return 'raised';
    if (calls.includes('confirm')) return calls.includes('refute') ? 'unsure' : 'confirm';
    return (['refute', 'unsure'] as const).find(call => calls.includes(call)) ?? 'not asked';
}

function asOne(findings: PanelItem[], judges: string[]): PanelItem {
    const [shown, ...grouped] = [...findings].sort(strongestFirst);
    const calls = Object.fromEntries(judges.map(judge => [judge, oneCall(findings.flatMap(d => d.calls[judge] ?? []))]));
    return {
        ...shown, grouped, calls, status: statusOf(calls, judges.length),
        item: withOthers(shown.item, grouped.map(d => d.item)),
        judges: judges.filter(judge => calls[judge] === 'raised'),
        members: [shown, ...grouped].flatMap(d => d.members ?? [{ judge: d.judges[0], item: d.item }]),
    };
}

/** A finding with the place and words of others that share its cause, each once. */
export function withOthers(item: OpenItem, others: OpenItem[]): OpenItem {
    const locations = [...(item.locations ?? [])];
    const known = new Set([item.id, ...locations.map(l => l.id)]);
    for (const o of others) {
        if (known.has(o.id) || !o.file) continue;
        known.add(o.id);
        locations.push({ file: o.file, ...(o.line ? { line: o.line } : {}), issue: o.issue, id: o.id }, ...(o.locations ?? []).filter(l => !l.id));
    }
    return locations.length ? { ...item, locations } : item;
}
