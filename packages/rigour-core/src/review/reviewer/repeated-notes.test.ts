import { describe, expect, it } from 'vitest';
import { account, type Verdict } from './verdict.js';

/**
 * One bug came back as a should-fix, a sibling note and stale-claim notes saying the same thing: a person read it four
 * times. A note on a shown item's lines in like words is that item seen again; a note about something else stays.
 */
const verdict = (extra: Partial<Verdict>): Verdict => ({ prior_points: [], redundant: [], reads: [], scans: [], merge_impact: [], findings: [], carried: [], resolved_previous: [], ...extra } as Verdict);

describe('notes that repeat a shown item', () => {
    it('are dropped, naming their reviewer on the item; a note about something else stays', () => {
        const { advisory, notes } = account(verdict({
            findings: [{ class: 'correctness', severity: 'should', file: 'src/git.ts', line: 40, issue: 'endBranch returns a commit SHA on a detached checkout, so replay() throws when it checks out that SHA', why: 'detached HEAD', consequence: 'replay throws on a detached checkout', quote: 'return sha;', reviewer: 'claude' }],
            claims: [
                { source: 'comment', claim: 'returns the branch name', file: 'src/git.ts', line: 38, holds: false, evidence: 'on a detached checkout endBranch returns a commit SHA, and replay() throws checking it out', reviewer: 'codex' },
                { source: 'comment', claim: 'the cache is cleared on exit', file: 'src/cache.ts', line: 3, holds: false, evidence: 'nothing clears it' },
            ],
            siblings: [{ changed: 'src/git.ts:40', sibling: 'src/git.ts:41', needs_same_change: true, has_it: false, why: 'endBranch returns a SHA on a detached checkout and replay() throws', reviewer: 'codex' }],
        } as Partial<Verdict>), undefined, () => true);
        expect(advisory).toHaveLength(1);
        expect(advisory[0].reviewer).toBe('claude+codex');
        expect(notes.map(n => `${n.kind} ${n.file}:${n.line}`)).toEqual(['claim src/cache.ts:3']);
    });
});
