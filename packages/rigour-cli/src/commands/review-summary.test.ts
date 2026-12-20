import { describe, expect, it } from 'vitest';
import type { Failure } from '@rigour-labs/core';
import { splitByChangedLines } from '@rigour-labs/core';
import { buildCiReviewSummary, renderGithubSummary } from './review-summary.js';

function failure(id: string, severity: Failure['severity'], file: string, line: number, details: string): Failure {
    return { id, title: id, details, hint: details, severity, provenance: 'traditional', files: [file], line };
}

describe('GitHub change review summary', () => {
    it('prioritizes severe findings and never includes raw secret-bearing messages', () => {
        const failures = [
            failure('style-drift', 'low', 'src/a.ts', 3, 'ordinary style'),
            failure('security-patterns', 'critical', 'src/shell.ts', 8, 'API_KEY=secret-value-that-must-not-appear'),
            failure('logic-drift', 'medium', 'src/logic.ts', 5, 'changed operator'),
        ];
        const summary = buildCiReviewSummary(failures, 5, { 'src/a.ts': new Set([3]), 'src/shell.ts': new Set([8]) });
        const markdown = renderGithubSummary(summary);
        expect(summary.findings.map(item => item.rule)).toEqual(['security-patterns', 'logic-drift', 'style-drift']);
        expect(summary.severity).toEqual({ critical: 1, high: 0, medium: 1, low: 1 });
        expect(summary.excluded_outside_changed_lines).toBe(2);
        expect(summary.changed_lines).toBe(2);
        expect(markdown).toContain('Trace the input and sink');
        expect(markdown).not.toContain('secret-value-that-must-not-appear');
    });

    it('caps output and escapes untrusted path text', () => {
        const failures = Array.from({ length: 8 }, (_, i) =>
            failure('style-drift', 'low', `src/bad\`\n${i}.ts`, i + 1, 'untrusted'));
        const summary = buildCiReviewSummary(failures, 8, {});
        const markdown = renderGithubSummary(summary);
        expect(summary.findings).toHaveLength(5);
        expect(summary.truncated).toBe(3);
        expect(markdown).not.toContain('bad`');
        expect(markdown).toContain('3 more finding(s)');
    });

    it('names the import a hallucinated-imports finding is about, with its file and line, in specifier characters only', () => {
        const named = failure('hallucinated-imports', 'critical', 'src/fetch.ts', 20, "Hallucinated imports in src/fetch.ts:\n  L20: import 'made-up-pkg/sub?raw' — Package 'made-up-pkg' not in package.json dependencies");
        const odd = failure('hallucinated-imports', 'critical', 'src/b.ts', 2, "Hallucinated imports in src/b.ts:\n  L2: import './x`<b>|y' — File not found");
        const markdown = renderGithubSummary(buildCiReviewSummary([named, odd], 2, {}));
        expect(markdown).toContain('`src/fetch.ts:20`');
        expect(markdown).toContain('The import `made-up-pkg/sub?raw` could not be resolved in the project.');
        expect(markdown).not.toContain('<b>');
        expect(markdown).toContain('The import `./x__b__y` could not be resolved');
    });

    it('does not imply a clean repository when changed lines pass', () => {
        const markdown = renderGithubSummary(buildCiReviewSummary([], 20, {}));
        expect(markdown).toContain('No findings on changed lines');
        expect(markdown).toContain('does not assess the full repository');
    });

    it('abstains from attributing file-level findings to changed line one', () => {
        const withLine = failure('security-patterns', 'high', 'src/a.ts', 5, 'specific line');
        const fileLevel = { ...failure('AST_COMPLEXITY', 'medium', 'src/a.ts', 1, 'whole file'), line: undefined };
        const split = splitByChangedLines([withLine, fileLevel], { 'src/a.ts': new Set([1, 5]) });
        expect(split.findings).toEqual([withLine]);
        expect(split.fileFindings).toEqual([fileLevel]);
        const summary = buildCiReviewSummary(split.findings, 2, { 'src/a.ts': new Set([1, 5]) }, split.fileFindings.length + split.unlocated);
        expect(renderGithubSummary(summary)).toContain('file-level finding(s) lacked a changed-line location');
    });
});
