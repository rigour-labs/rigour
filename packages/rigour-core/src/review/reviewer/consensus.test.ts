import { describe, expect, it } from 'vitest';
import { agreement, mayShareCause, textSimilarity } from './consensus.js';
import { FINDING_PAIRS, type FindingPair } from './__tests__/finding-pairs.js';
import { account, mergeVerdicts, type OpenItem, type Verdict } from './verdict.js';

/** The rule before the judges were asked, which made two findings one by itself: kept here to measure the new one against. */
function matchedByScore(a: OpenItem, b: OpenItem): boolean {
    if (a.file !== b.file) return false;
    const text = textSimilarity(a, b);
    const distance = Math.abs(a.line! - b.line!);
    const line = distance <= 5 ? 1 - distance / 6 : 0;
    if (line === 0 && text < 0.5) return false;
    if (text < 0.15 && !(distance === 0 && a.class === b.class)) return false;
    return 0.4 * text + 0.35 * line + 0.25 * (a.class === b.class ? 1 : 0) >= 0.5;
}

/** Of the pairs with one cause, how many a rule names; and how many it names of those with two. */
function measure(rule: (a: OpenItem, b: OpenItem) => boolean) {
    const named = (pairs: FindingPair[]) => pairs.filter(p => rule(p.a, p.b)).length;
    return { oneCause: named(FINDING_PAIRS.filter(p => p.oneCause)), twoCauses: named(FINDING_PAIRS.filter(p => !p.oneCause)) };
}

describe('the labelled pairs of findings', () => {
    it('are at least twenty, in several languages, with one cause and with two, on one line and in two files', () => {
        expect(FINDING_PAIRS.length).toBeGreaterThanOrEqual(20);
        expect(new Set(FINDING_PAIRS.map(p => p.language)).size).toBeGreaterThanOrEqual(8);
        for (const oneCause of [true, false]) {
            const pairs = FINDING_PAIRS.filter(p => p.oneCause === oneCause);
            expect(pairs.filter(p => p.a.file === p.b.file && p.a.line === p.b.line).length).toBeGreaterThanOrEqual(4);
            expect(pairs.filter(p => p.a.file !== p.b.file).length).toBeGreaterThanOrEqual(4);
        }
    });

    // The numbers docs/REVIEWER.md gives: change both when a rule or a pair changes.
    it('were matched by the score for 4 of 15 with one cause, and for 9 of 14 with two', () => {
        expect(FINDING_PAIRS.filter(p => p.oneCause)).toHaveLength(15);
        expect(FINDING_PAIRS.filter(p => !p.oneCause)).toHaveLength(14);
        expect(measure(matchedByScore)).toEqual({ oneCause: 4, twoCauses: 9 });
    });

    it('are suggested to the judges for 13 of 15 with one cause; and taken as one without a judge for 3, never for two bugs', () => {
        expect(measure((a, b) => mayShareCause(a, b) > 0)).toEqual({ oneCause: 13, twoCauses: 11 });
        expect(measure((a, b) => agreement(a, b) > 0)).toEqual({ oneCause: 3, twoCauses: 0 });
    });
});

const item = (place: string, issue: string, consequence: string, quote?: string): OpenItem => ({ id: `${place} ${issue}`, kind: 'finding', class: 'correctness', file: place.split(':')[0], line: Number(place.split(':')[1]), issue, consequence, ...(quote ? { quote } : {}) });

describe('two judges writing the same finding', () => {
    const a = item('src/a.ts:10', 'the window is not bounded at both ends', 'reads every past event', 'where at >= start');

    it('is like words about the same code at the same place, whatever the spacing of the quote', () => {
        expect(agreement(a, { ...a, id: 'b', line: 12, issue: 'the window is not bounded at its ends', quote: '  where  at >= start\n  order by at' })).toBeGreaterThan(0.5);
        expect(agreement(a, { ...a, id: 'b', file: 'src/b.ts' })).toBe(0);
        expect(agreement(a, { ...a, id: 'b', line: 40 })).toBe(0);
        expect(agreement(a, { ...a, id: 'b', issue: 'one user reads the events of another', consequence: 'data leaks' })).toBe(0);
    });

    it('is not like words about other code: another quote, or a name the other does not use', () => {
        expect(agreement(a, { ...a, id: 'b', line: 11, quote: 'and team_id = $1' })).toBe(0);
        const size = item('src/s.ts:3', '`pageSize` is not checked before the query', 'fails with a 500');
        expect(agreement(size, { ...size, id: 'b', issue: '`sortBy` is not checked before the query' })).toBe(0);
        expect(agreement(size, { ...size, id: 'b', issue: 'the page size is not checked before the query' })).toBeGreaterThan(0.5);
    });
});

describe('two findings worth asking about', () => {
    it('are near each other, or use the same name or like words in two files; a class, a file or a consequence alone is not enough', () => {
        const writer = item('src/key.ts:8', '`eventKey` changes when a user edits the row', 'the row is sent as a new event');
        expect(mayShareCause(writer, item('src/key.ts:12', 'nothing alike', 'no word in common'))).toBeGreaterThan(0);
        expect(mayShareCause(writer, item('src/key.ts:80', 'nothing alike', 'no word in common'))).toBe(0);
        expect(mayShareCause(writer, item('src/send.ts:41', 'the dedupe on eventKey misses an edited row', 'a user gets the mail twice'))).toBeGreaterThan(0);
        expect(mayShareCause(writer, item('src/list.ts:5', 'the page keeps no order', 'the row is shown twice'))).toBe(0);
    });
});

describe('two judges without a panel', () => {
    /** The pairs shown as one item when `judges` raise the two findings: each in its own review, merged as a full review does. */
    const folded = (judges: [string, string], pairs = FINDING_PAIRS) => pairs.filter(({ a, b }) => {
        const [x, y] = [a, b].map((found, i): Verdict => ({ prior_points: [], redundant: [], reads: [], scans: [], merge_impact: [], carried: [], resolved_previous: [], reviewer: judges[i], findings: [{ ...found, file: found.file!, input: 'any' }] }));
        return account(mergeVerdicts([x, y]), undefined, () => true).open.length === 1;
    });

    it('folds only what both plainly wrote, where like words alone folded 4 pairs of different bugs', () => {
        const [one, two] = [FINDING_PAIRS.filter(p => p.oneCause), FINDING_PAIRS.filter(p => !p.oneCause)];
        expect([folded(['claude', 'codex'], one).length, folded(['claude', 'codex'], two).length]).toEqual([3, 0]);
        // One judge's own findings, and the passes of one, are folded as before: a point repeated along the change is one item.
        for (const judges of [['claude', 'claude'], ['claude:correctness', 'claude:cleanup']] as Array<[string, string]>) expect([folded(judges, one).length, folded(judges, two).length]).toEqual([3, 4]);
    });

    it('keeps the findings grouped under an item an earlier round left open when a judge raises it again', () => {
        const grouped = { file: 'src/send.ts', line: 41, issue: 'the mail goes out twice', id: 'x' };
        const found = { class: 'correctness', file: 'src/key.ts', line: 8, issue: 'the key changes on an edit', consequence: 'sent twice', input: 'an edit', quote: 'key()' };
        const verdict: Verdict = { prior_points: [], redundant: [], reads: [], scans: [], merge_impact: [], carried: [], resolved_previous: [], findings: [found] };
        const [before] = account(verdict, undefined, () => true).open;
        expect(account(verdict, [{ ...before, locations: [grouped, { file: 'src/old.ts' }] }], () => true).open).toMatchObject([{ id: before.id, locations: [grouped] }]);
    });
});
