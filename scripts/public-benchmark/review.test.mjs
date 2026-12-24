import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { groupsIn, matchIn, modelsIn } from './answers.mjs';
import { sameJudge } from './clone.mjs';
import { findingsOf, peeked } from './findings.mjs';

test('the findings are what a review shows: what blocks, five should-fixes and the review points', () => {
    const item = (issue, over = {}) => ({ issue, file: 'src/a.ts', line: 3, ...over });
    const reviewer = { items: [item('blocks', { input: 'x', consequence: 'y' })], advisory: Array.from({ length: 7 }, (_, i) => item(`should ${i}`)), reviewPoints: [item('rename it', { suggestion: 'call it b' })], notes: [item('a note')], unverified: [item('not there')], disputed: [item('disputed')] };
    const findings = findingsOf([{ title: 'Unused export', details: 'nothing imports it', files: ['src/b.ts'] }], reviewer);
    assert.deepEqual(findings.map(f => f.tier), ['check', 'blocking', ...Array(5).fill('should-fix'), 'review point']);
    assert.deepEqual(findings[0], { tier: 'check', path: 'src/b.ts', line: null, text: 'src/b.ts: Unused export. nothing imports it' });
    assert.equal(findings[1].text, 'src/a.ts:3: blocks\nInput: x\nConsequence: y');
    assert.equal(findings.at(-1).text, 'src/a.ts:3: rename it\nChange: call it b');
});

test('a judge that read the golden comments or another run is caught; the checkout and Rigour\'s own inputs are not', () => {
    const [clone, work] = ['clone', 'work'].map(name => path.resolve('/bench', name));
    const checkout = path.join(work, 'runs', 'a', 'repo', 'checkout');
    const read = (...targets) => peeked({ reviewers: [{ reviewer: 'claude', trace: { calls: targets.map(target => ({ tool: 'Read', target })) } }, { reviewer: 'codex' }] }, checkout, [clone, work]);
    assert.deepEqual(read(path.join(checkout, 'src/a.ts'), 'src/a.ts', path.resolve('/tmp/rigour-reviewer-x/full.diff'), 'golden_comments'), []);
    const [golden, other] = [path.join(clone, 'offline/golden_comments/all.json'), path.join(work, 'runs/b/report.txt')];
    assert.deepEqual(read(golden, other, `${clone}-notes/a.txt`), [golden, other]);
    assert.deepEqual(peeked(undefined, checkout, [clone]), []);
});

test('answers are read as the benchmark reads them, and a grouping that is not one is refused', () => {
    assert.deepEqual(matchIn('```json\n{"reasoning": "same", "match": true, "confidence": 0.8}\n```'), { match: true, confidence: 0.8, reasoning: 'same' });
    assert.equal(matchIn('{"match": false}').match, false);
    for (const text of ['match: true', '{"reasoning": "no answer"}', '']) assert.equal(matchIn(text), undefined);
    assert.deepEqual(groupsIn('{"groups": [[0, 2], [1]]}', 3), [[0, 2], [1]]);
    for (const groups of [[[0, 1]], [[0], [0, 1, 2]], [[0, 1, 3]], [0, 1, 2], 'all']) assert.equal(groupsIn(JSON.stringify({ groups }), 3), undefined);
});

test('a published judge is the same model only by its own name, with or without its date', () => {
    const judges = ['anthropic_judge-one', 'anthropic_judge-two-20260101'];
    assert.equal(sameJudge(judges, 'judge-one'), 'anthropic_judge-one');
    assert.equal(sameJudge(judges, 'judge-one-20260301'), 'anthropic_judge-one');
    assert.equal(sameJudge(judges, 'judge-two'), 'anthropic_judge-two-20260101');
    for (const other of ['judge-two-20260202', 'judge', 'judge-one-mini', undefined]) assert.equal(sameJudge(judges, other), undefined);
    assert.deepEqual(modelsIn('{"type":"system"}\n{"type":"result","modelUsage":{"small":{"outputTokens":3},"judge-one[1m]":{"outputTokens":90}}}\nnot json "modelUsage"'), ['judge-one']);
});
