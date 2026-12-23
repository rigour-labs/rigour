/**
 * Two or three judges as a panel, run around the consensus rules (consensus.ts). What the judges plainly
 * wrote alike is one finding; a finding a strict majority raised is confirmed. Every other
 * judge then cross-examines, in one batched call each, only the findings it did not raise: confirm
 * or refute with the code that shows it, quoted at its file:line and checked as a finding's quote is; no
 * such quote or no answer is unsure. In the same call it says which of them share a cause (same-cause.ts): those a
 * majority calls one are one finding, the others kept on it. The calls decide by majority; a disputed finding is shown and never blocks. A finding disputed before, on a file no
 * commit has touched since, stays disputed without another call; past the item cap, disputed too.
 *
 * Every finding keeps what a later re-scoring needs (who raised it, every judge's call, the
 * cross-examination answers, each judge's own item and the class), so a probabilistic truth model
 * can be fitted to the ledger later without running anyone again.
 */
import { createHash } from 'crypto';
import { agreement, clusterItems, near, order, statusOf, type Call, type PanelStatus } from './consensus.js';
import { crossExamPrompt } from './prompt.js';
import { SameCause, withOthers, type SharedCause } from './same-cause.js';
import type { OpenItem } from './verdict.js';

/** Raised by hand when how a panel decides changes (consensus.ts, same-cause.ts, or what makes an answer count). */
const DECISION_VERSION = 3;
/** A question that lists a finding which may share a cause, so the key covers all a cross-examination may ask. */
const SAMPLE = [{ id: '', class: '', issue: '', may_share_cause_with: [{ id: '', class: '', issue: '' }] }];
/**
 * What a panel's verdict rests on besides the review prompt: what a cross-examination asks and how its answers decide. In
 * the verdict's keys only with a panel on, so a verdict an earlier version decided by other rules is reviewed again.
 */
export const PANEL_KEY = `panel ${DECISION_VERSION} ${createHash('sha256').update(crossExamPrompt('<repo>', '<head>', '<d>', SAMPLE)).digest('hex').slice(0, 12)}`;

export interface PanelItem {
    /** The item as its first raiser reported it. */
    item: OpenItem;
    /** The judges who raised it unprompted. */
    judges: string[];
    /** Every judge's call on it, raised or answered in cross-examination. */
    calls: Record<string, Call>;
    /** Every cross-examination answer about it, with the code each judge quoted. */
    cross?: Array<{ by: string; call: Call; evidence?: string; quote?: string; /** The findings it showed to share this one's cause. */ same_cause?: SharedCause[] }>;
    /** Each judge's own item when more than one wrote it: what a later re-scoring of the panel needs. */
    members?: Array<{ judge: string; item: OpenItem }>;
    status: PanelStatus;
    /** The other findings a majority said share this one's cause, each as it was decided on its own (same-cause.ts). */
    grouped?: PanelItem[];
    /** Why it is disputed without a cross-examination (over the cap, disputed before and untouched since). */
    note?: string;
}

/** A judge's answer about another judge's items: confirm or refute, each with the code that shows it. */
export interface Answer { id: string; call: 'confirm' | 'refute' | 'unsure'; evidence?: string; quote?: string; same_cause?: SharedCause[] }

/** Why a finding disputed in an earlier round stays disputed without another call. */
export const DISPUTED_BEFORE = 'disputed before; its file is unchanged since';

export interface PanelInput {
    judges: string[];
    items: OpenItem[][];
    /** Items disputed in the previous verdict, and the files changed since it. */
    previousDisputed: OpenItem[];
    touched: Set<string>;
    maxItems: number;
    /**
     * Asks `judge` about items other judges raised; resolves to its answers (a missing one counts as unsure), or to why it
     * made no call at all (it stopped at its share of the cost cap): then it was not asked, and the reason is kept.
     */
    ask: (judge: string, items: OpenItem[]) => Promise<Answer[] | { noCall: string }>;
    /** Why no more agent runs may start today (a daily cap), checked before each judge's cross-examination. */
    capped?: () => string | undefined;
    /** Whether an answer shows real code: its quote is in the checkout, at a `file:line` its evidence names. */
    evidenced: (answer: Answer) => boolean;
}

/** The panel's decision on every finding any judge raised. */
export async function runPanel(input: PanelInput): Promise<PanelItem[]> {
    const n = input.judges.length;
    const clusters = clusterItems(input.judges, input.items);
    const decided: PanelItem[] = clusters.map(c => {
        const raisers = [...new Set(c.members.map(m => m.judge))];
        const calls: Record<string, Call> = Object.fromEntries(raisers.map(j => [j, 'raised' as Call]));
        const [first, ...others] = c.members.map(m => m.item);
        // The same words about two places of a file are one finding, with both places.
        const elsewhere = others.filter(o => !near(first, o)).map(o => ({ file: o.file!, line: o.line }));
        const item = { ...first, evidence: c.members.map(m => m.item.evidence).find(Boolean), ...(elsewhere.length ? { locations: [...(first.locations ?? []), ...elsewhere] } : {}) };
        return { item, judges: raisers, calls, status: statusOf(calls, n), ...(c.members.length > 1 ? { members: c.members } : {}) };
    });
    const undecided = decided.filter(d => d.status !== 'confirmed');
    const disputedBefore = (item: OpenItem) => !!item.file && !input.touched.has(item.file) && input.previousDisputed.some(p => agreement(item, p) > 0);
    for (const d of undecided.filter(d => disputedBefore(d.item))) {
        for (const judge of input.judges) d.calls[judge] ??= 'not asked';
        d.status = 'disputed';
        d.note = DISPUTED_BEFORE;
    }
    const toAsk = undecided.filter(d => !d.note).sort((a, b) => order(a.item, b.item));
    for (const d of toAsk.slice(input.maxItems)) {
        for (const judge of input.judges) d.calls[judge] ??= 'not asked';
        d.status = 'disputed';
        d.note = `over review.reviewer.panel_max_items (${input.maxItems})`;
    }
    const asked = toAsk.slice(0, input.maxItems);
    const sameCause = new SameCause(asked, decided.filter(d => d.status === 'confirmed'));
    // One batched call per judge, about every asked finding it did not raise; the calls run together.
    await Promise.all(input.judges.map(async judge => {
        const mine = asked.filter(d => !d.judges.includes(judge));
        if (!mine.length) return;
        const cap = input.capped?.();
        if (cap) {
            for (const d of mine) {
                d.calls[judge] = 'not asked';
                d.note = cap;
            }
            return;
        }
        let answers: Answer[] = [];
        try {
            const got = await input.ask(judge, mine.map(d => sameCause.question(d)));
            if (!Array.isArray(got)) {
                for (const d of mine) {
                    d.calls[judge] = 'not asked';
                    d.note = got.noCall;
                }
                return;
            }
            answers = got;
        } catch {
            answers = [];
        }
        for (const d of mine) {
            const answer = answers.find(x => x.id === d.item.id);
            d.calls[judge] = answer && input.evidenced(answer) ? answer.call : 'unsure';
            const shared = answer ? sameCause.hear(judge, d, answer, input.evidenced) : [];
            d.cross = [...(d.cross ?? []), { by: judge, call: d.calls[judge], ...(answer?.evidence ? { evidence: answer.evidence } : {}), ...(answer?.quote ? { quote: answer.quote } : {}), ...(shared.length ? { same_cause: shared } : {}) }];
        }
    }));
    for (const d of asked) d.status = statusOf(d.calls, n);
    return sameCause.group(decided, input.judges).sort((x, y) => order(x.item, y.item));
}

/** The answers in a judge's cross-examination reply; nothing usable is no answers (every item then disputed). */
export function parseAnswers(text: string): Answer[] {
    const candidates = [text.trim(), ...[...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map(m => m[1].trim()), ...[...text.matchAll(/\{\s*"answers"/g)].map(m => text.slice(m.index))];
    for (const candidate of candidates) {
        for (let end = candidate.lastIndexOf('}'); end > 0; end = candidate.lastIndexOf('}', end - 1)) {
            try {
                const parsed = JSON.parse(candidate.slice(0, end + 1));
                if (!Array.isArray(parsed?.answers)) continue;
                return parsed.answers.filter((a: any) => typeof a?.id === 'string' && ['confirm', 'refute', 'unsure'].includes(a.call))
                    .map((a: any) => ({ id: a.id, call: a.call, ...(typeof a.evidence === 'string' ? { evidence: a.evidence } : {}), ...(typeof a.quote === 'string' ? { quote: a.quote } : {}), ...(Array.isArray(a.same_cause) ? { same_cause: sharedCauses(a.same_cause) } : {}) }));
            } catch {
                // not a whole object yet: try a shorter one
            }
        }
    }
    return [];
}

/** The well-formed entries of an answer's shared causes; anything else says nothing. */
function sharedCauses(said: any[]): SharedCause[] {
    return said.filter(c => typeof c?.id === 'string' && typeof c.evidence === 'string' && typeof c.quote === 'string').map(c => ({ id: c.id, evidence: c.evidence, quote: c.quote }));
}

/** What a panel's decision is placed beside: the ids an earlier round left open, and whether a person dismissed a finding. */
interface Standing { earlier?: Set<string>; dismissed?: (item: OpenItem) => boolean }

/**
 * The accounting with the panel's decision applied: the judges' own items leave, and only what it confirmed blocks. An item
 * an earlier round left open stays open until it is resolved with evidence, whatever this panel says of it; a group that
 * holds one adds its other findings to it.
 */
export function applyPanel<T extends { open: OpenItem[] }>(accounted: T, judgeItemIds: Set<string>, decided: PanelItem[], { earlier = new Set(), dismissed = () => false }: Standing = {}): T & { disputed: OpenItem[]; dropped: OpenItem[] } {
    const standing = accounted.open.filter(item => !judgeItemIds.has(item.id) || earlier.has(item.id));
    const fresh: PanelItem[] = [];
    for (const d of decided) {
        const own = [d.item, ...(d.grouped ?? []).map(g => g.item)];
        // Never onto one the team dismissed: that one leaves, and would take the others with it.
        const at = standing.findIndex(item => !dismissed(item) && own.some(o => o.id === item.id && earlier.has(o.id)));
        if (at >= 0) standing[at] = withOthers(standing[at], own);
        else if (d.grouped || !earlier.has(d.item.id)) fresh.push(d);
    }
    const withJudges = (d: PanelItem): OpenItem => ({ ...shownOf(d, dismissed), reviewer: d.judges.join('+') });
    const confirmed = fresh.filter(d => d.status === 'confirmed').map(withJudges);
    return {
        ...accounted,
        open: [...standing, ...confirmed.filter(c => !standing.some(o => o.id === c.id))],
        disputed: fresh.filter(d => d.status === 'disputed').map(withJudges),
        dropped: fresh.filter(d => d.status === 'dropped').map(withJudges),
    };
}

/** The finding a group is shown as: the strongest a person has not dismissed, so a dismissal of one never carries off another. */
function shownOf(d: PanelItem, dismissed: (item: OpenItem) => boolean): OpenItem {
    const other = dismissed(d.item) ? d.grouped?.find(g => !dismissed(g.item)) : undefined;
    if (!other) return d.item;
    const { locations, ...shown } = d.item;
    return withOthers({ ...other.item }, [shown, ...d.grouped!.filter(g => g !== other).map(g => g.item)]);
}
