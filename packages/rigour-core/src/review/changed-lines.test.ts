import { describe, expect, it } from 'vitest';
import type { Failure } from '../types/index.js';
import { splitByChangedLines } from './changed-lines.js';
import { findingKey, legacyFindingKey } from './quiet.js';
import { identifyFinding } from './finding-identity.js';

const grouped = (lines: number[]): Failure => ({
    id: 'test-quality',
    title: 'AI test quality issues in tests/test_proxy.py',
    details: `AI test quality issues in tests/test_proxy.py:\n${lines.map(line => `  L${line}: [no-assertion] Test has no assertions`).join('\n')}`,
    files: ['tests/test_proxy.py'],
    line: lines[0],
    lines,
    severity: 'medium',
} as Failure);

describe('a finding that groups a file\'s violations', () => {
    it('becomes one finding per violation on a line the change touched', () => {
        // One note listed 104 pre-existing tests of a touched file, and 1 the change added.
        const before = Array.from({ length: 104 }, (_, i) => 10 + i * 5);
        const split = splitByChangedLines([grouped([...before, 700])], { 'tests/test_proxy.py': new Set([698, 699, 700]) });
        expect(split.findings).toHaveLength(1);
        const [finding] = split.findings;
        expect(finding.lines).toEqual([700]);
        expect(finding.line).toBe(700);
        expect(finding.details.match(/^\s*L\d+:/gm)).toEqual(['  L700:']);
        expect(finding.details.startsWith('AI test quality issues in tests/test_proxy.py:')).toBe(true);
    });

    it('splits a group whose violations are all on changed lines, and leaves it outside the change when none is', () => {
        const split = splitByChangedLines([grouped([3, 9])], { 'tests/test_proxy.py': new Set([3, 9]) });
        expect(split.findings.map(f => [f.line, f.lines])).toEqual([[3, [3]], [9, [9]]]);
        expect(splitByChangedLines([grouped([3, 9])], { 'tests/test_proxy.py': new Set([50]) }).outside).toBe(1);
    });

    it('keeps two notes on one line together, as one finding on that line', () => {
        const twice: Failure = { ...grouped([4, 9]), details: 'Security-deprecated APIs in a.ts:\n  L4: new Buffer()\n  L4: Buffer() constructor\n  L9: new Buffer()', lines: [4, 4, 9] };
        const split = splitByChangedLines([twice], { 'tests/test_proxy.py': new Set([4, 9]) });
        expect(split.findings.map(f => [f.line, f.details.split('\n').length])).toEqual([[4, 3], [9, 2]]);
    });

    it('leaves a finding with one violation as its check made it, keyed as its check keyed it', () => {
        const one = { ...grouped([7]), keyDetails: 'unresolved import \'x\'' };
        expect(splitByChangedLines([one], { 'tests/test_proxy.py': new Set([7]) }).findings[0]).toBe(one);
    });

    it('keys each violation on its own, so a dismissal holds when another violation in the file comes or goes', () => {
        // The review keys each on the code of its line (finding-identity.ts): here, each test's own name.
        const code = (_file: string, line: number) => `def test_case_${line}():`;
        const touched = (lines: number[], changed: number[]) => splitByChangedLines([grouped(lines)], { 'tests/test_proxy.py': new Set(changed) }).findings
            .map(f => identifyFinding(f, code));
        const [three] = touched([3, 9], [3]);
        const [nine] = touched([3, 9], [9]);
        expect(findingKey(three)).not.toBe(findingKey(nine));
        // A third test without assertions further down leaves the first one's key as it was.
        expect(findingKey(touched([3, 9, 20], [3])[0])).toBe(findingKey(three));
    });

    it('keeps the group\'s legacy key on each violation, so a dismissal of the whole group still holds', () => {
        const all = grouped([3, 9, 20]);
        const [first] = splitByChangedLines([all], { 'tests/test_proxy.py': new Set([3]) }).findings;
        const second = splitByChangedLines([grouped([3, 9, 20])], { 'tests/test_proxy.py': new Set([9, 20]) }).findings;
        expect(second).toHaveLength(2);
        // The key the group had before (its whole message), which a dismissal of it was recorded with.
        for (const violation of [first, ...second]) expect(legacyFindingKey(violation)).toBe(legacyFindingKey(all));
    });

    it('shows only the new test when an old one lost its last assert in the same change: the deleted line is no line of the finding', () => {
        // Known gap: the old test's own line did not change (only its assert line was deleted), so narrowing leaves it
        // out and this change's review does not report it.
        const split = splitByChangedLines([grouped([5, 40])], { 'tests/test_proxy.py': new Set([40, 41, 42]) });
        expect(split.findings[0].lines).toEqual([40]);
    });
});

