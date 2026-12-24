import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluate, f1Difference, scoreTools, tally, totals } from './scoring.mjs';

const golden = (...rows) => rows.map(([comment, category]) => ({ comment, category, severity: 'High' }));
/** Answers from a list of matching pairs: `['g1 c1', …]`, with confidence 0.5 unless given as `g1 c1 0.9`. */
const answers = (...pairs) => (comment, candidate) => {
    const pair = pairs.map(p => p.split(' ')).find(([g, c]) => g === comment && c === candidate);
    return pair ? { match: true, confidence: Number(pair[2] ?? 0.5), reasoning: 'same' } : { match: false, confidence: 0 };
};

test('a candidate that matches is never a false positive, even when another one is named for the golden comment', () => {
    const e = evaluate(golden(['g1', 'bug'], ['g2', 'bug']), ['c1', 'c2', 'c3'], undefined, answers('g1 c1 0.6', 'g1 c2 0.9'));
    assert.deepEqual([e.tp, e.fp, e.fn], [1, 1, 1]);
    assert.equal(e.true_positives[0].matched_candidate, 'c2');
    assert.deepEqual(e.false_positives, [{ candidate: 'c3' }]);
});

test('a duplicate of a matched candidate is not a false positive; a duplicate of an unmatched one still is', () => {
    const e = evaluate(golden(['g1', 'bug']), ['c1', 'c2', 'c3', 'c4'], [[0, 1], [2, 3]], answers('g1 c1'));
    assert.deepEqual(e.false_positives, [{ candidate: 'c3' }, { candidate: 'c4' }]);
    assert.equal(e.total_candidates, 4);
});

test('candidates with the same text are one false positive, and no candidate at all misses every golden comment', () => {
    assert.equal(evaluate(golden(['g1', 'bug']), ['c1', 'c1'], [[0], [1]], answers()).fp, 1);
    const none = evaluate(golden(['g1', 'bug'], ['g2', 'bug']), [], [], answers());
    assert.deepEqual([none.tp, none.fp, none.fn, none.precision], [0, 0, 2, 0]);
    assert.equal(evaluate([], ['c1'], [], answers()).skipped, true);
});

test('a question without an answer matches nothing and is counted as an error', () => {
    const e = evaluate(golden(['g1', 'bug']), ['c1'], [], () => ({ error: 'timed out' }));
    assert.deepEqual([e.tp, e.fp, e.errors_count], [0, 1, 1]);
});

test('a match on a category the profile leaves out counts neither way, and a missed one is not a miss', () => {
    const e = evaluate(golden(['g1', 'bug'], ['g2', 'style'], ['g3', 'speculative'], ['g4', 'perf']), ['c1', 'c2', 'c3'], undefined, answers('g1 c1', 'g2 c2'));
    assert.deepEqual(tally(e, 'core'), { tp: 1, fp: 1, fn: 1, candidates: 3 });
    assert.deepEqual(tally(e, 'strict'), { tp: 1, fp: 1, fn: 0, candidates: 3 });
    assert.deepEqual(tally(e, 'all'), { tp: 2, fp: 1, fn: 2, candidates: 3 });
    // An evaluation written before golden comments had categories takes them from the golden files.
    const bare = { ...e, true_positives: [{ golden_comment: 'g2' }], false_negatives: [{ golden_comment: 'g1' }] };
    assert.deepEqual(tally(bare, 'core', new Map([['g1', 'bug'], ['g2', 'style']])), { tp: 0, fp: 1, fn: 1, candidates: 3 });
});

test('scores are of the sums over pull requests, not the average of each pull request', () => {
    const t = totals([{ tp: 1, fp: 0, fn: 0, candidates: 1 }, { tp: 1, fp: 3, fn: 1, candidates: 5 }]);
    assert.deepEqual([t.precision, t.recall, t.perPr], [0.4, 2 / 3, 3]);
    assert.equal(t.f1.toFixed(4), '0.5000');
    assert.equal(totals([]).f1, 0);
    const evaluations = { u1: { a: evaluate(golden(['g1', 'bug']), ['c1'], [], answers('g1 c1')), b: { skipped: true } }, u2: { a: evaluate(golden(['g1', 'bug']), ['c1'], [], answers()) } };
    assert.deepEqual([...scoreTools(evaluations, 'core', new Map())].map(([tool, s]) => [tool, s.prs, s.tp, s.fp]), [['a', 2, 1, 1]]);
    assert.equal(scoreTools(evaluations, 'core', new Map(), new Set(['u1'])).get('a').f1, 1);
});

test('the difference between two runs is the same every time it is worked out, and none for the same scores', () => {
    const a = Array.from({ length: 20 }, (_, i) => ({ tp: i % 2, fp: 1, fn: 1, candidates: 2 }));
    const b = a.map(t => ({ ...t, tp: t.tp + 1, fn: 0 }));
    assert.deepEqual(f1Difference(a, a), { difference: 0, low: 0, high: 0 });
    const d = f1Difference(a, b);
    assert.deepEqual(d, f1Difference(a, b));
    assert.ok(d.low > 0 && d.low <= d.difference && d.difference <= d.high);
});
