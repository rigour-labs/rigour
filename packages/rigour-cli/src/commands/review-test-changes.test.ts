import { expect, it } from 'vitest';
import { summaryBody } from './review-post-summary.js';
import { testChangeLines, testChangesBlock, testChangeSummary, recordedTestChanges } from './review-test-changes.js';
import { eventsOfPr } from './studio-pulls-rounds.js';
import type { ThreadEvent } from '@rigour-labs/core';

it('posts base-side evidence in the summary and preserves partial coverage', () => {
    const tests = { files: ['a.test.ts'], changes: [{ kind: 'test' as const, change: 'removed' as const, before: { file: 'a.test.ts', line: 8, group: '[]', declaration: 'it("charges", …)' } }], incomplete: ['dynamic.test.ts'] };
    const text = summaryBody({ status: 'PASS', failures: [], test_changes: tests }, 0, 0, 0);
    expect(text).toContain('base a.test.ts:8');
    expect(text).toContain('Incomplete comparison');
    expect(testChangeLines(undefined)).toEqual([]);
    expect(testChangeSummary(tests)).toBe('1 unmatched · Incomplete comparison');
});

it('words a test missing from a partly read file as possibly moved, never as removed', () => {
    const before = { file: 'a.test.ts', line: 2, group: '[]', declaration: 'it("two", …)' };
    const tests = { files: ['a.test.ts'], changes: [{ kind: 'test' as const, change: 'possibly-moved' as const, before }], incomplete: ['a.test.ts (unsupported declaration or syntax)'] };
    expect(testChangeSummary(tests)).toBe('1 possibly moved · Incomplete comparison');
    expect(testChangeLines(tests)[0]).toBe('base test possibly moved or renamed (its file is only partly read) · base a.test.ts:2 it("two", …)');
});

it('associates a deterministic comparison without requiring a model round and isolates reused branches', () => {
    const test: ThreadEvent = { at: 'now', task: 't', branch: 'b', kind: 'test-comparison', head: '123', base: 'abc', lines: ['one change'] };
    expect(recordedTestChanges([test, test])).toHaveLength(1);
    const one: ThreadEvent = { ...test, kind: 'merge', pr: 1, head: 'later' };
    expect(recordedTestChanges(eventsOfPr([test, one], 1))).toHaveLength(0);
    expect(recordedTestChanges(eventsOfPr([{ ...test, pr: 1 }, one], 1))).toHaveLength(1);
    expect(recordedTestChanges(eventsOfPr([test, { ...one, head: test.head }], 1))).toHaveLength(1);
    expect(recordedTestChanges(eventsOfPr([test, one, { ...one, pr: 2 }], 2))).toHaveLength(0);
});

it('lists the test changes once: in full for CI, and for a person only that the comparison was incomplete (the items are the should-fix list)', () => {
    const tests = { files: ['a.test.ts'], changes: [{ kind: 'test' as const, change: 'removed' as const, before: { file: 'a.test.ts', line: 8, group: '[]', declaration: 'it("charges", …)' } }], incomplete: ['dynamic.test.ts'] };
    expect(testChangesBlock(tests, true)).toEqual(['Test changes (advisory)', '    base test no longer matched · base a.test.ts:8 it("charges", …)', '    Incomplete comparison · dynamic.test.ts (1 paths)']);
    expect(testChangesBlock(tests, false)).toEqual(['Test changes', '    Incomplete comparison · dynamic.test.ts (1 paths)']);
    expect(testChangesBlock({ ...tests, incomplete: [] }, false)).toEqual([]);
});

