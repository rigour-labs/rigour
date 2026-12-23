import { describe, expect, it } from 'vitest';
import { mostImportantFirst } from './importance.js';
import { account, type Finding, type OpenItem, type Verdict } from './verdict.js';

const item = (issue: string, cls: string, kind: OpenItem['kind'] = 'finding'): OpenItem => ({ id: issue, kind, class: cls, issue });
const order = (...items: OpenItem[]) => mostImportantFirst(items).map(i => i.issue);

describe('mostImportantFirst', () => {
    it('puts what a colleague asked for first, then a wrong outcome, a cost, and what is only untidy', () => {
        expect(order(item('comment', 'stale-claim'), item('cost', 'production-cost'), item('bug', 'correctness'), item('asked', 'prior point', 'prior'))).toEqual(['asked', 'bug', 'cost', 'comment']);
    });

    it('keeps the judge\'s order among equals, and does not change the list it is given', () => {
        const given = [item('first', 'correctness'), item('copy', 'duplication'), item('second', 'repo-rule'), item('dead', 'dead-code')];
        expect(order(...given)).toEqual(['first', 'second', 'copy', 'dead']);
        expect(mostImportantFirst(given)).not.toBe(given);
        expect(given.map(i => i.issue)).toEqual(['first', 'copy', 'second', 'dead']);
    });

    it('never puts a class it does not know behind a cost', () => {
        expect(order(item('cost', 'production-cost'), item('hole', 'security'), item('odd', 'constructor'))).toEqual(['hole', 'odd', 'cost']);
    });
});

describe('the should-fixes of a verdict', () => {
    const finding = (cls: string, file: string, line: number, issue: string): Finding => ({ class: cls, severity: 'should', file, line, issue, why: 'w', input: 'i', consequence: 'c', quote: 'q' });
    const shown = (...findings: Finding[]) => account({ prior_points: [], redundant: [], reads: [], scans: [], merge_impact: [], journey: [], siblings: [], claims: [], carried: [], resolved_previous: [], findings } as unknown as Verdict, undefined, () => true).advisory;

    it('start with the wrong outcome a judge wrote last, so it is not folded behind five remarks', () => {
        const remarks = ['alpha docstring', 'bravo heading', 'charlie sentence', 'delta remark', 'echo paragraph'].map((issue, i) => finding('stale-claim', `f${i}.ts`, 1, issue));
        const advisory = shown(...remarks, finding('correctness', 'job.ts', 1, 'zero is treated as absent'));
        expect(advisory).toHaveLength(6);
        expect(advisory[0].issue).toBe('zero is treated as absent');
    });

    it('show a point made twice on the same lines as the wrong outcome, not as the remark that came first', () => {
        const advisory = shown(finding('stale-claim', 'job.ts', 4, 'the comment says the total skips a refund of zero'), finding('correctness', 'job.ts', 5, 'the total skips a refund of zero'));
        expect(advisory.map(i => [i.class, i.locations?.length])).toEqual([['correctness', 1]]);
    });
});
