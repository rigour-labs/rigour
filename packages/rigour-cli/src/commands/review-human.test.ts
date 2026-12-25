import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Failure, QualityReceipt, ReviewResult } from '@rigour-labs/core';
import { printHuman, type HumanContext } from './review-human.js';

let dir: string;
let out: string[];

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-human-'));
    out = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void out.push(args.join(' ')));
});
afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
});

const finding = (n: number, over: Partial<Failure> = {}): Failure => ({
    id: 'unused-export', title: `export f${n} is used nowhere`, details: '', files: ['src/a.ts'], line: n, hint: 'Remove the export.', ...over,
} as Failure);

const result = (over: Partial<ReviewResult> = {}): ReviewResult => ({
    status: 'PASS', findings: [], fileFindings: [], contextFindings: [], advisory: [], muted: 0, dismissed: 0, dismissedByGate: {},
    unlocated: 0, excludedOutsideChangedLines: 0, preexisting: 0, preexistingByCheck: {}, outsideChangeByCheck: {}, changedLines: { 'src/a.ts': new Set([1]), 'src/b.ts': new Set([2]) },
    report: { status: 'PASS', failures: [] } as never, gateErrors: [], controlFilesChanged: [], hints: [], covered: [], blockingByCheck: {}, ...over,
});

const receipt = (over: Partial<QualityReceipt> = {}): QualityReceipt => ({
    functions: 3, reviewed: 0, changedSinceReview: 0, lowRisk: 1, notCovered: [{ file: 'src/a.ts', function: 'f', start: 1, score: 4 }],
    reviewers: {}, otherFiles: 0, setAside: 0, ...over,
} as QualityReceipt);

const show = (r: ReviewResult, over: Partial<HumanContext> = {}) => {
    printHuman(r, { cwd: dir, scope: 'this branch against main', commits: 10, ms: 3200, receipt: null, ...over });
    return out.join('\n');
};

describe('rigour review, as a person reads it', () => {
    it('says what it reviewed, then the verdict', () => {
        const text = show(result());
        expect(text).toContain('Rigour reviewed this branch against main: 10 commits, 2 files, 3 s.');
        expect(text).toContain('✔ Nothing to fix in what this changed.');
    });

    it('lists at most five findings with where, what and the fix, and points at the rest', () => {
        const text = show(result({ status: 'FAIL', findings: [1, 2, 3, 4, 5, 6, 7].map(n => finding(n)) }));
        expect(text).toContain('✘ 7 things to fix before this is ready');
        expect(text).toContain('src/a.ts:5  export f5 is used nowhere');
        expect(text).not.toContain('export f6');
        expect(text).toContain('→ Remove the export.');
        expect(text).toContain('rigour dismiss');
        expect(text).toContain('…and 2 more: rigour review --all');
    });

    it('says which must rules nothing checked and which rest on the agent\'s word, and never "nothing to fix" over an unchecked one', () => {
        const rule = { id: 'a', source: 'AGENTS.md', line: 4, text: 'Every job must take the lock.', stops: true, files: ['src/a.ts'] };
        const text = show(result({ rules: [{ ...rule, state: 'not-checked' }, { ...rule, id: 'b', line: 5, state: 'agent-says-kept', at: 'src/a.ts:2', said: 'the lock is taken first' }], rulesUnplaced: 2 }));
        expect(text).toContain('Review incomplete. Must rules were not checked independently.');
        expect(text).not.toMatch(/nothing to fix/i);
        expect(text).toContain('Not checked, though this change touches what they are about: 1');
        expect(text).toContain('AGENTS.md:4  Every job must take the lock.');
        expect(text).toContain('The agent that wrote this says so itself; no one else checked: 1');
        expect(text).toContain('src/a.ts:2  the lock is taken first');
        expect(text).toContain('Not matched to this change: 2 must rules of your team that do not say clearly enough where they apply (rigour rules).');
    });

    it('offers a broken rule to a person to accept, and names a rule the change took out', () => {
        const text = show(result({ status: 'FAIL', findings: [finding(1, { id: 'team-rule' })], rulesDropped: [{ source: 'AGENTS.md', line: 3, text: 'Never use eval.' }] }));
        expect(text).toContain('right to break it here? a person can accept it: rigour dismiss');
        expect(text).not.toContain('not a bug?');
        expect(text).not.toContain('Dismiss it once');
        expect(text).toContain('This change takes out or rewords 1 must rule of your team:');
    });

    it('lists every finding with --all', () => {
        const text = show(result({ status: 'FAIL', findings: [1, 2, 3, 4, 5, 6, 7].map(n => finding(n)) }), { all: true });
        expect(text).toContain('export f7 is used nowhere');
        expect(text).not.toContain('--all');
    });

    it('is not finished, with the project\'s own install command, when the type checks need dependencies', () => {
        fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), '');
        const text = show(result({ status: 'ERROR', gateErrors: ['typed-checks-unavailable'], typedError: "tsconfig.json cannot be loaded: File 'x' not found." }));
        expect(text).toContain('⚠ Not finished: the type checks need your dependencies installed');
        expect(text).toContain('Run pnpm install, then rigour review again. Everything else found nothing.');
        expect(text).not.toContain('Nothing to fix');
    });

    it('names a check that could not run for another reason', () => {
        fs.mkdirSync(path.join(dir, 'node_modules'));
        const text = show(result({ status: 'ERROR', gateErrors: ['typed-checks-unavailable'], typedError: 'tsconfig.json cannot be loaded: bad JSON' }));
        expect(text).toContain('⚠ Not finished: typed-checks-unavailable could not run (tsconfig.json cannot be loaded: bad JSON)');
    });

    it('says why the typed checks were not run when this run may not execute the project\'s code', () => {
        fs.mkdirSync(path.join(dir, 'node_modules'));
        const text = show(result({ status: 'ERROR', gateErrors: ['typed-checks-unavailable'], typedNotRun: 'the tsconfig extends .svelte-kit' }));
        expect(text).toContain('⚠ Not finished: typed-checks-unavailable could not run (the tsconfig extends .svelte-kit)');
    });

    it('keeps notes and old-code issues to one quiet line each', () => {
        const text = show(result({ advisory: [finding(1)], fileFindings: [finding(2)], preexisting: 12, excludedOutsideChangedLines: 3 }));
        expect(text).toContain('Also seen, never blocking: 2 notes (rigour review --notes)');
        expect(text).toContain('Not shown: 12 issues the code already had before this change (review.show_preexisting: true lists them).');
        expect(text).toContain('Not shown: 3 issues on lines this change did not touch.');
        const byCheck = show(result({ preexisting: 12, excludedOutsideChangedLines: 3, preexistingByCheck: { 'ast-analysis': 11, 'file-size': 1 }, outsideChangeByCheck: { 'file-size': 2, 'style-drift': 1 } }));
        expect(byCheck).toContain('Not shown: 12 issues the code already had before this change: ast-analysis 11, file-size 1 (review.show_preexisting: true lists them).');
        expect(byCheck).toContain('Not shown: 3 issues on lines this change did not touch: file-size 2, style-drift 1.');
        // A finding about a changed file as a whole fails its check with no row: the line names the check.
        const whole = show(result({ fileFindings: [finding(0, { id: 'style-drift', line: undefined }), finding(0, { id: 'AST_COMPLEXITY', line: undefined })] }));
        expect(whole).toContain('About a changed file as a whole: AST_COMPLEXITY 1, style-drift 1, shown with --notes.');
        expect(show(result({ fileFindings: [finding(0, { id: 'style-drift', line: undefined })] }), { notes: true })).toContain('About a changed file as a whole: style-drift 1 (listed below).');
        expect(text).not.toContain('export f1');
        expect(show(result({ advisory: [finding(1)] }), { notes: true })).toContain('src/a.ts:1  export f1 is used nowhere');
    });

    it('shows tests the change removed or skipped as points to fix that never block, without --notes', () => {
        // A revert that deleted 6 integration tests printed PASS and "Nothing to fix", the removals hidden among the notes.
        const removed = (n: number) => finding(n, { id: 'verification-integrity', title: 'Base test no longer matched', severity: 'medium',
            files: ['src/budgets.integration.test.tsx'], details: `test removed: "budgets" > it("creates a team scope ${n}", …)` });
        const moved = finding(9, { id: 'verification-integrity', title: 'Base test possibly moved or renamed', severity: 'low', details: 'test possibly-moved: it("x", …)' });
        const text = show(result({ advisory: [1, 2, 3, 4, 5, 6].map(removed).concat(moved) }));
        expect(text).toContain('✔ Nothing blocks this change.');
        expect(text).not.toContain('Nothing to fix');
        expect(text).toContain('Should fix, never blocks: 6 tests removed or turned off by this change');
        expect(text).toContain('src/budgets.integration.test.tsx:1  test removed: "budgets" > it("creates a team scope 1", …)');
        expect(text).toContain('…and 1 more');
        expect(text).not.toContain('test possibly-moved'); // a test that may only have moved stays a note
        expect(show(result({ advisory: [moved] }))).toContain('✔ Nothing to fix in what this changed.');
    });

    it('says "tests or test settings" when a line of CI or runner config is among the tests turned off', () => {
        const setting = finding(4, { id: 'verification-integrity', title: 'setting skipped', severity: 'medium', files: ['.github/workflows/ci.yml'], details: 'setting skipped: continue-on-error: true' });
        const test = finding(2, { id: 'verification-integrity', title: 'test skipped', severity: 'medium', files: ['tests/test_a.py'], details: 'test skipped: @pytest.mark.skip' });
        expect(show(result({ advisory: [setting, test] }))).toContain('Should fix, never blocks: 2 tests or test settings removed or turned off by this change');
        expect(show(result({ advisory: [test] }))).toContain('Should fix, never blocks: 1 test removed or turned off by this change');
    });

    it('lists each note under its own line with --notes, never under a "Not shown" line', () => {
        const hint = 'nested-scan src/a.ts:9: confirm the sizes';
        show(result({ advisory: [finding(1)], fileFindings: [finding(0, { id: 'style-drift', line: undefined, title: 'naming drifts' })], hints: [hint], preexisting: 12, excludedOutsideChangedLines: 3 }), { notes: true });
        const at = (text: string) => out.findIndex(l => l.includes(text));
        expect(out[at('Also seen, never blocking: 2 notes') + 1]).toBe('    src/a.ts:1  export f1 is used nowhere');
        expect(out[at('Of these, about a changed file as a whole: style-drift 1') + 1]).toBe('    src/a.ts:?  naming drifts');
        expect(out[at('To confirm by hand: 1 hint') + 1]).toBe(`    ${hint}`);
        // Nothing indented follows a "Not shown" line: it lists nothing.
        for (const i of out.flatMap((l, k) => (l.startsWith('Not shown') ? [k] : []))) expect(out[i + 1] ?? '').not.toMatch(/^ {2}/);
        expect(at('Not shown')).toBeGreaterThan(at('To confirm by hand'));
    });

    it('says when a diff was compared with no base, so old-code issues are shown', () => {
        expect(show(result({ baseUnknown: true }))).toContain('Compared with no base: HEAD already holds this diff');
        out = [];
        expect(show(result({}))).not.toContain('Compared with no base');
    });

    it('counts the hints a person should confirm, and lists them with --notes', () => {
        const hint = 'nested-scan src/a.ts:9: match() scans its `rows` argument and is called inside a loop; confirm the sizes or index the inner collection once';
        expect(show(result({ hints: [hint] }))).toContain('To confirm by hand: 1 hint (rigour review --notes)');
        out = [];
        expect(show(result({ hints: [hint] }), { notes: true })).toContain(`  ${hint}`);
    });

    it('hides the receipt until agents have reviewed something, unless asked', () => {
        expect(show(result(), { receipt: receipt() })).not.toContain('Quality receipt');
        out = [];
        expect(show(result(), { receipt: receipt(), showReceipt: true })).toContain('Quality receipt');
        out = [];
        expect(show(result(), { receipt: receipt({ reviewed: 1 }) })).toContain('Quality receipt');
    });

    it('offers setup once, only where Rigour is not set up', () => {
        expect(show(result())).toContain('Next: rigour setup checks this while your agent works and before every push.');
        out = [];
        fs.writeFileSync(path.join(dir, 'rigour.yml'), 'version: 1\n');
        expect(show(result())).not.toContain('Next:');
    });

    it('says so when there is nothing to review', () => {
        expect(show(result({ report: null }))).toBe('No changes to review.');
    });
});

describe('rigour review --reviewer with no model', () => {
    it('says no model is configured and how to configure one, never "nothing to fix"', () => {
        const text = show(result(), { reviewerUnavailable: 'no reviewer installed: claude' });
        expect(text).not.toContain('✔ Nothing to fix');
        expect(text).toContain('✘ The model review did not run: no model is configured here (no reviewer installed: claude).');
        expect(text).toContain('The checks found nothing to fix in what this changed; the review counts as failed until the model review runs.');
        expect(text).toContain('To configure one: install and sign in to a reviewer CLI (claude, codex or cursor-agent)');
    });

    it('names another reason as it is, with the findings still listed', () => {
        const text = show(result({ status: 'FAIL', findings: [finding(1)] }), { reviewerUnavailable: 'claude skipped under profile work: no isolated home' });
        expect(text).toContain('✘ 1 thing to fix before this is ready');
        expect(text).toContain('✘ The model review did not run: claude skipped under profile work: no isolated home.');
        expect(text).not.toContain('The checks found nothing to fix');
        expect(text).not.toContain('no model is configured');
    });
});

describe('rigour review, lessons from past fixes', () => {
    const lesson = finding(4, { id: 'semantic-bugs', title: '[learned/require-option-redirect-1a2b3c4d] fetch() is missing `redirect`', hint: 'Learned from fix ae6159e3 in src/http.ts.' });

    it('lists a learned rule\'s advice by default, outside the folded notes, and does not call the change clean', () => {
        const text = show(result({ advisory: [lesson, finding(9)] }));
        expect(text).toContain('✔ Nothing blocks this change.');
        expect(text).not.toContain('Nothing to fix in what this changed');
        expect(text).toContain('From a past fix here, never blocks: 1 place this change may repeat it');
        expect(text).toContain('src/a.ts:4  [learned/require-option-redirect-1a2b3c4d] fetch() is missing `redirect`');
        expect(text).toContain('→ Learned from fix ae6159e3 in src/http.ts.');
        expect(text).toContain('Also seen, never blocking: 1 note (rigour review --notes)');
    });

    it('prints no lessons line when no learned rule fired', () => {
        expect(show(result({ advisory: [finding(9)] }))).not.toContain('From a past fix');
    });
});
