import { describe, expect, it } from 'vitest';
import type { Failure } from '../types/index.js';
import { splitByChangedLines } from './changed-lines.js';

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
    it('keeps only the violations on lines the change touched', () => {
        // One note listed 104 pre-existing tests of a touched file, and 1 the change added.
        const before = Array.from({ length: 104 }, (_, i) => 10 + i * 5);
        const split = splitByChangedLines([grouped([...before, 700])], { 'tests/test_proxy.py': new Set([698, 699, 700]) });
        expect(split.findings).toHaveLength(1);
        const [finding] = split.findings;
        expect(finding.lines).toEqual([700]);
        expect(finding.anchorLine).toBe(700);
        expect(finding.details.match(/^\s*L\d+:/gm)).toEqual(['  L700:']);
        expect(finding.details.startsWith('AI test quality issues in tests/test_proxy.py:')).toBe(true);
    });

    it('is left as it is when every violation is on a changed line, and outside the change when none is', () => {
        const all = grouped([3, 9]);
        expect(splitByChangedLines([all], { 'tests/test_proxy.py': new Set([3, 9]) }).findings[0]).toBe(all);
        expect(splitByChangedLines([grouped([3, 9])], { 'tests/test_proxy.py': new Set([50]) }).outside).toBe(1);
    });
});
