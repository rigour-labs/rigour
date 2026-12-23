import { describe, expect, it } from 'vitest';
import { applyPanel, parseAnswers, runPanel, type Answer, type PanelInput } from './panel.js';
import type { OpenItem } from './verdict.js';

let n = 0;
const item = (place: string, issue: string, consequence: string, quote: string): OpenItem => {
    const [file, line] = place.split(':');
    return { id: `f${++n}`, kind: 'finding', class: 'correctness', file, line: Number(line), issue, consequence, quote };
};
/** An answer counts with a quote at a file:line of this pretend checkout. */
const evidenced = (answer: Answer) => !!answer.quote && !answer.quote.includes('made up') && /src\/\w+\.ts:\d+/.test(answer.evidence ?? '');

/** The writer of a key and the reader that dedupes on it: one cause in two files. */
const writer = () => item('src/key.ts:8', '`eventKey` changes when a user edits the row', 'the row is sent as a new event', 'return `${row.id}:${row.updated_at}`;');
const reader = () => item('src/send.ts:41', 'the dedupe on `eventKey` misses an edited row', 'the customer gets the mail twice', 'if (await seen(eventKey(row))) return;');
/** Two bugs on one line, in one class. */
const tax = () => item('src/pay.ts:33', 'the discount is applied after tax', 'the customer is charged too much', 'const total = withTax(cart) - discount(cart);');
const empty = () => item('src/pay.ts:33', 'an empty cart gives a negative total', 'a refund is issued for nothing', 'const total = withTax(cart) - discount(cart);');

const confirm = (id: string, extra: Partial<Answer> = {}): Answer => ({ id, call: 'confirm', evidence: 'src/key.ts:8 it does', quote: 'return `${row.id}:${row.updated_at}`;', ...extra });
const refute = (id: string): Answer => ({ ...confirm(id), call: 'refute' });
const shared = (id: string) => ({ same_cause: [{ id, evidence: 'src/key.ts:8 the key holds updated_at', quote: 'return `${row.id}:${row.updated_at}`;' }] });

async function panel(items: OpenItem[][], answers: Record<string, Answer[]>, extra: Partial<PanelInput> = {}) {
    const asked: Record<string, OpenItem[]> = {};
    const judges = ['a', 'b', 'c'].slice(0, items.length);
    const decided = await runPanel({
        judges, items, previousDisputed: [], touched: new Set(), maxItems: 20, evidenced,
        ask: async (judge, mine) => { asked[judge] = [...(asked[judge] ?? []), ...mine]; return answers[judge] ?? []; }, ...extra,
    });
    return { decided, asked };
}

describe('two bugs on one line', () => {
    it('stay two when the judges confirm both and say nothing of a shared cause', async () => {
        const [x, y] = [tax(), empty()];
        const { decided } = await panel([[x], [y]], { a: [confirm(y.id)], b: [confirm(x.id)] });
        expect(decided.map(d => [d.item.issue, d.judges, d.status])).toEqual([[x.issue, ['a'], 'confirmed'], [y.issue, ['b'], 'confirmed']]);
    });

    it('stay two when only one judge calls them one', async () => {
        const [x, y] = [tax(), empty()];
        const { decided } = await panel([[x], [y]], { a: [{ ...confirm(y.id), same_cause: [{ id: x.id, evidence: 'src/pay.ts:33', quote: 'withTax(cart)' }] }], b: [confirm(x.id)] });
        expect(decided).toHaveLength(2);
    });
});

describe('one cause seen from two files', () => {
    it('is one confirmed finding when both judges show the shared cause, with the other kept on it', async () => {
        const [x, y] = [writer(), reader()];
        const { decided } = await panel([[x], [y]], { a: [{ id: y.id, call: 'unsure', ...shared(x.id) }], b: [confirm(x.id, shared(y.id))] });
        expect(decided).toHaveLength(1);
        expect(decided[0]).toMatchObject({ judges: ['a', 'b'], calls: { a: 'raised', b: 'raised' }, status: 'confirmed', item: { id: x.id, file: 'src/key.ts', locations: [{ file: 'src/send.ts', line: 41, issue: y.issue, id: y.id }] } });
        // The other finding is kept whole, with who raised it and what the judges answered about it.
        expect(decided[0].grouped).toMatchObject([{ item: { id: y.id }, judges: ['b'], calls: { b: 'raised', a: 'unsure' }, status: 'disputed' }]);
        expect(decided[0].members?.map(m => `${m.judge}:${m.item.id}`)).toEqual([`a:${x.id}`, `b:${y.id}`]);
    });

    it('asks each judge once, in the call it makes anyway, naming what may share the cause', async () => {
        const [x, y, z] = [writer(), reader(), tax()];
        let calls = 0;
        const { asked } = await panel([[x, z], [y]], {}, { ask: async (judge, mine) => { calls++; asked2[judge] = mine; return []; } });
        const seen = Object.fromEntries(Object.entries(asked2).map(([judge, mine]) => [judge, mine.map(i => [i.id, ((i as { may_share_cause_with?: OpenItem[] }).may_share_cause_with ?? []).map(o => o.id)])]));
        expect(asked).toEqual({});
        expect(calls).toBe(2);
        expect(seen).toEqual({ a: [[y.id, [x.id]]], b: [[x.id, [y.id]], [z.id, []]] });
    });
    const asked2: Record<string, OpenItem[]> = {};

    it('stays two on a quote that is not there, no quote, a finding it was not offered, or a malformed answer', async () => {
        const [x, y] = [writer(), reader()];
        const good = { a: [confirm(y.id, shared(x.id))], b: [confirm(x.id, shared(y.id))] };
        expect((await panel([[x], [y]], good)).decided).toHaveLength(1);
        for (const bad of [
            [{ id: x.id, evidence: 'src/key.ts:8', quote: 'made up' }], [{ id: x.id, evidence: 'src/key.ts:8' }], [{ id: x.id, quote: 'return' }], [{ ...shared(x.id).same_cause[0], id: 'nobody' }],
            [], [null], 'yes', { id: x.id }, [y.id],
            // Real code, in a file neither finding names and with no name both mention: it shows nothing about these two.
            [{ id: x.id, evidence: 'src/other.ts:3', quote: 'import fs from "fs";' }],
        ]) {
            const text = JSON.stringify({ answers: [{ ...confirm(y.id), same_cause: bad }] });
            const { decided } = await panel([[x], [y]], { ...good, a: parseAnswers(text) });
            expect(decided.map(d => [d.item.id, d.status]), text).toEqual([[x.id, 'confirmed'], [y.id, 'confirmed']]);
        }
    });

    it('takes a shared cause in a third file when the quoted code names what both findings name', async () => {
        const [x, y] = [writer(), reader()];
        const third = (id: string) => ({ same_cause: [{ id, evidence: 'src/base.ts:2 both come from here', quote: 'export const eventKey = keyOf;' }] });
        expect((await panel([[x], [y]], { a: [confirm(y.id, third(x.id))], b: [confirm(x.id, third(y.id))] })).decided).toHaveLength(1);
    });
});

describe('no judge can make a finding disappear', () => {
    it('does not count a judge that refutes one of the two, and leaves the tie disputed', async () => {
        const [x, y] = [writer(), reader()];
        const { decided } = await panel([[x], [y]], { a: [{ ...refute(y.id), ...shared(x.id) }], b: [confirm(x.id, shared(y.id))] });
        expect(decided.map(d => [d.item.id, d.status])).toEqual([[x.id, 'confirmed'], [y.id, 'disputed']]);
        // Nor one that refutes it without the code to show: the answer is unsure, and its word on the cause is no better.
        const bare = await panel([[x], [y]], { a: [{ id: y.id, call: 'refute', ...shared(x.id) }], b: [confirm(x.id, shared(y.id))] });
        expect(bare.decided.map(d => [d.item.id, d.calls.a])).toEqual([[x.id, 'raised'], [y.id, 'unsure']]);
    });

    it('needs a majority of three judges, and never leaves a group weaker than what is in it', async () => {
        const [x, y] = [writer(), reader()];
        const alone = await panel([[x], [y], []], { c: [confirm(x.id, shared(y.id)), confirm(y.id, shared(x.id))] });
        expect(alone.decided).toHaveLength(2); // one judge, saying it twice
        const most = await panel([[x], [y], []], { a: [confirm(y.id, shared(x.id))], b: [refute(x.id)], c: [confirm(x.id, shared(y.id)), confirm(y.id)] });
        expect(most.decided).toHaveLength(1);
        // Each judge once: a and b raised one of the two, whatever b answered about the other; c confirmed both.
        expect(most.decided[0]).toMatchObject({ calls: { a: 'raised', b: 'raised', c: 'confirm' }, status: 'confirmed', item: { id: y.id } }); // nobody refuted y: it is the stronger one
        expect(most.decided[0].item.locations).toEqual([{ file: 'src/key.ts', line: 8, issue: x.issue, id: x.id }]);
    });

    it('counts a third judge that confirmed one and refuted the other as unsure', async () => {
        const [x, y] = [writer(), reader()];
        const { decided } = await panel([[x], [y], []], { a: [confirm(y.id, shared(x.id))], b: [confirm(x.id, shared(y.id))], c: [confirm(x.id), refute(y.id)] });
        expect(decided).toHaveLength(1);
        expect(decided[0].calls).toEqual({ a: 'raised', b: 'raised', c: 'unsure' });
    });

    it('does not chain two findings the judges were asked about and did not call one', async () => {
        const [x, y] = [writer(), reader()];
        const z = item('src/log.ts:5', '`eventKey` is logged with the row of the customer', 'the customer mail lands in the log', 'log(eventKey(row), row);');
        const { decided } = await panel([[x], [y], [z]], {
            a: [confirm(y.id, shared(x.id)), confirm(z.id)],
            b: [confirm(x.id, shared(y.id)), confirm(z.id, shared(y.id))],
            c: [confirm(y.id, shared(z.id)), confirm(x.id)],
        });
        expect(decided.map(d => [d.item.id, (d.grouped ?? []).map(g => g.item.id)])).toEqual([[x.id, [y.id]], [z.id, []]]);
    });

    it('puts two findings of one judge under the one another wrote for both, only when the judges say so', async () => {
        const both = item('src/board.ts:10', 'both reads, rows and cards, are unbounded', 'reads grow with the board', 'const rows = await readRows();');
        const [rows, cards] = [item('src/board.ts:10', 'the read of rows has no limit', 'reads grow with the board', 'const rows = await readRows();'), item('src/board.ts:12', 'the read of cards has no limit', 'reads grow with the board', 'const cards = await readCards();')];
        const at = (id: string) => ({ id, evidence: 'src/board.ts:10 no limit', quote: 'await readRows()' });
        expect((await panel([[both], [rows, cards]], { a: [confirm(rows.id), confirm(cards.id)], b: [confirm(both.id)] })).decided).toHaveLength(3);
        const said = await panel([[both], [rows, cards]], { a: [confirm(rows.id, { same_cause: [at(both.id)] }), confirm(cards.id, { same_cause: [at(both.id)] })], b: [confirm(both.id, { same_cause: [at(rows.id), at(cards.id)] })] });
        expect(said.decided).toHaveLength(1);
        expect(said.decided[0].item.locations?.map(l => l.id).concat(said.decided[0].item.id).sort()).toEqual([both.id, rows.id, cards.id].sort());
        expect(said.decided[0].calls).toEqual({ a: 'raised', b: 'raised' });
    });
});

describe('a grouped finding in the accounting', () => {
    const group = async () => {
        const [x, y] = [writer(), reader()];
        const { decided } = await panel([[x], [y]], { a: [confirm(y.id, shared(x.id))], b: [confirm(x.id, shared(y.id))] });
        return { x, y, decided, ids: new Set([x.id, y.id]) };
    };

    it('blocks once, by both judges, with the place and words of the other', async () => {
        const { x, y, decided, ids } = await group();
        const { open } = applyPanel({ open: [x, y] }, ids, decided);
        expect(open).toMatchObject([{ id: x.id, reviewer: 'a+b', locations: [{ file: 'src/send.ts', line: 41, issue: y.issue }] }]);
    });

    it('adds the others to a finding an earlier round left open, instead of standing beside it', async () => {
        const { x, y, decided, ids } = await group();
        const carried = { ...y, status: 'carried' as const };
        const { open } = applyPanel({ open: [x, carried] }, ids, decided, { earlier: new Set([y.id]) });
        expect(open).toMatchObject([{ id: y.id, status: 'carried', locations: [{ file: 'src/key.ts', line: 8, issue: x.issue, id: x.id }] }]);
        // Told apart by id: reading the stored verdict again adds nothing twice.
        expect(applyPanel({ open }, ids, decided, { earlier: new Set([y.id]) }).open[0].locations).toHaveLength(1);
    });

    it('is not carried off by a dismissal of one of its findings: the one nobody dismissed is shown', async () => {
        const { x, y, decided, ids } = await group();
        const dismissed = (i: OpenItem) => i.id === x.id;
        expect(applyPanel({ open: [x, y] }, ids, decided, { dismissed }).open).toMatchObject([{ id: y.id, reviewer: 'a+b', locations: [{ id: x.id, file: 'src/key.ts' }] }]);
        expect(applyPanel({ open: [x, y] }, ids, decided, { dismissed: () => true }).open).toMatchObject([{ id: x.id }]);
    });

    it('is not carried off by one dismissed in an earlier round either: that one goes, the new finding still blocks', async () => {
        const { x, y, decided, ids } = await group();
        const carried = { ...y, status: 'carried' as const };
        const { open } = applyPanel({ open: [x, carried] }, ids, decided, { earlier: new Set([y.id]), dismissed: i => i.id === y.id });
        expect(open.filter(i => i.id !== y.id)).toMatchObject([{ id: x.id, reviewer: 'a+b' }]);
    });
});
