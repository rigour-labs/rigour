import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GateRunner } from './runner.js';
import { RetryLoopBreakerGate } from './retry-loop-breaker.js';
import { ContentGate } from './content.js';
import { ConfigSchema } from '../types/index.js';
import { blockingGates, reportNotes } from '../services/report-notes.js';
import { renderFullReport, renderGateGrid } from '../services/terminal-renderer.js';

/** Only the content check (a TODO is advice): every other gate off, so the verdict is the content check's alone. */
function config(extra: Record<string, unknown> = {}) {
    return ConfigSchema.parse({
        version: 1,
        gates: {
            forbid_todos: true, required_files: [], context: { enabled: false }, environment: { enabled: false },
            structure: { enabled: false }, retry_loop_breaker: { enabled: false }, agent_team: { enabled: false },
            checkpoint: { enabled: false }, security: { enabled: false }, frontend_secret_exposure: { enabled: false },
            duplication_drift: { enabled: false }, hallucinated_imports: { enabled: false }, inconsistent_error_handling: { enabled: false },
            context_window_artifacts: { enabled: false }, promise_safety: { enabled: false }, phantom_apis: { enabled: false },
            deprecated_apis: { enabled: false }, test_quality: { enabled: false }, side_effect_analysis: { enabled: false },
            style_drift: { enabled: false }, logic_drift: { enabled: false }, semantic_bugs: { enabled: false },
        },
        ...extra,
    });
}

describe('rigour check: the verdict', () => {
    let dir: string;
    beforeEach(async () => {
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rigour-check-verdict-'));
        await fs.writeFile(path.join(dir, 'index.ts'), '// TODO: handle overflow\nexport const add = (a: number, b: number) => a + b;\n');
    });
    afterEach(async () => { await fs.remove(dir); });

    it('passes on advice alone, as review does: a TODO is a note, its gate NOTE, listed and never a FAIL', async () => {
        const report = await new GateRunner(config()).run(dir, undefined, undefined, { record: false });
        const todo = report.failures.find(f => f.id === 'content-check');
        expect(todo).toBeDefined();
        expect(report.status).toBe('PASS');
        expect(todo?.note).toBe(true);
        expect(report.summary['content-check']).toBe('NOTE');
        expect(reportNotes(report)).toEqual([todo]);
        expect(blockingGates(report)).toEqual([]);
        expect(renderFullReport(report)).toContain('ALL GATES PASSED (1 NOTE, NOT BLOCKING)');
    });

    it('fails on every finding with --strict, the verdict before advice stopped failing a check', async () => {
        const report = await new GateRunner(config()).run(dir, undefined, undefined, { record: false, strict: true });
        expect(report.status).toBe('FAIL');
        expect(report.failures.find(f => f.id === 'content-check')?.note).toBeUndefined();
        expect(report.summary['content-check']).toBe('FAIL');
    });

    it('fails on advice when the team turned heuristics back on (review.include_heuristics), as review does', async () => {
        const report = await new GateRunner(config({ review: { include_heuristics: true } })).run(dir, undefined, undefined, { record: false });
        expect(report.status).toBe('FAIL');
    });

    it("fails when one of the team's commands fails, whatever that finding's severity", async () => {
        const report = await new GateRunner(config({ commands: { lint: `${process.execPath} -e "process.exit(1)"` } })).run(dir, undefined, undefined, { record: false });
        expect(report.status).toBe('FAIL');
        expect(report.summary.lint).toBe('FAIL');
        expect(blockingGates(report)).toEqual(['lint']);
        const text = renderFullReport(report);
        expect(text).toContain('RIGOUR CAUGHT 1 ISSUE TO FIX (+1 NOTE, NOT BLOCKING)');
    });

    it('counts the retry loop breaker, which stops an agent, as deciding whatever its severity; a content finding is not', () => {
        expect(new RetryLoopBreakerGate({} as any).decisive).toBe(true);
        expect(new ContentGate({} as any).decisive).toBe(false);
    });

    it('leaves findings and the summary as the gates said for a caller that decides itself (a review)', async () => {
        const report = await new GateRunner(config()).run(dir, undefined, undefined, { record: false, markNotes: false });
        expect(report.failures.find(f => f.id === 'content-check')?.note).toBeUndefined();
        expect(report.summary['content-check']).toBe('FAIL');
    });
});

describe('the gates box', () => {
    const strip = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, '');

    it('lines the gates up in columns as wide as the longest name, counts the ones that passed and says what the marks mean', () => {
        const grid = strip(renderGateGrid([
            { id: 'environment-alignment', status: 'PASS' }, { id: 'content-check', status: 'NOTE' },
            { id: 'security-patterns', status: 'FAIL' }, { id: 'inconsistent-error-handling', status: 'FAIL' },
            { id: 'style-drift', status: 'SKIP', reason: 'no main branch' },
        ])).split('\n');
        expect(grid[0]).toBe('  Gates:');
        // One column: two names of 27 characters do not fit in the box side by side.
        expect(grid.slice(1, 5)).toEqual(['  • content-check', '  ✗ security-patterns', '  ✗ inconsistent-error-handling', '  - style-drift']);
        expect(grid).toContain('  ✓ 1 other passed');
        expect(grid).toContain('  - style-drift skipped: no main branch');
        expect(grid[grid.length - 1]).toBe('  ✗ must fix   • notes only   - skipped');
        for (const line of grid) expect(line.length).toBeLessThanOrEqual(58);
    });

    it('puts as many gates on a row as fit, each column as wide as the longest name', () => {
        const gates = ['content-check', 'file-size', 'ast-analysis', 'duplication-drift'].map(id => ({ id, status: 'FAIL' as const }));
        expect(strip(renderGateGrid(gates)).split('\n').slice(1, 3)).toEqual(['  ✗ content-check      ✗ file-size', '  ✗ ast-analysis       ✗ duplication-drift']);
    });

    it('wraps a line too long for the box at a space, inside its border, indented under its text', () => {
        const title = 'Security: Frontend Secret Exposure — GitHub Personal Access Token, in a title far too long for one line';
        const report = { status: 'FAIL', summary: { x: 'FAIL' }, failures: [{ id: 'x', title, details: 'd', severity: 'critical', files: ['src/components/Token.tsx'], line: 1 }], stats: { duration_ms: 1, score: 80 } } as any;
        const lines = strip(renderFullReport(report)).split('\n');
        const boxed = lines.filter(line => line.startsWith('\u2502'));
        for (const line of boxed) expect(line.length).toBe(60); // the border, 58 columns, the border
        const at = boxed.findIndex(line => line.includes('src/components/Token.tsx:1'));
        expect(boxed[at + 1]).toMatch(/^\u2502 {5}\S/); // the rest of the title, indented under it
        expect(boxed.slice(at, at + 3).join(' ').replace(/[\u2502]/g, ' ').replace(/\s+/g, ' ')).toContain('in a title far too long for one line');
    });
});
