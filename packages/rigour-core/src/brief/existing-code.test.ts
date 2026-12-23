import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { patternsOf } from '../pattern-index/declarations.js';
import { getDefaultIndexPath } from '../pattern-index/indexer.js';
import { readAgentEvents } from '../review/effectiveness.js';
import { briefFile, briefingText, buildBriefing, fileBriefingText } from './briefing.js';
import { existingCodeForEdit, existingCodeForGoal, mayDeclare } from './existing-code.js';

let repo: string;
const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
};
/** The index as a full build writes it, over the files given. */
const index = (...files: string[]) => {
    const patterns = files.flatMap(f => patternsOf(path.join(repo, f), fs.readFileSync(path.join(repo, f), 'utf8'), repo));
    fs.mkdirSync(path.dirname(getDefaultIndexPath(repo)), { recursive: true });
    fs.writeFileSync(getDefaultIndexPath(repo), JSON.stringify({ version: '1.0.0', patterns: patterns.map(p => ({ ...p, embedding: [0.1, -0.2] })), files: [] }, null, 2));
};

const MONEY = `/** Cents as dollars, for showing to a customer. */
export function formatMoney(cents: number): string {
    const sign = cents < 0 ? '-' : '';
    return sign + '$' + (Math.abs(cents) / 100).toFixed(2);
}
`;

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-code-'));
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
    write('src/utils/money.ts', MONEY);
    write('src/invoice.ts', 'export function invoiceTotal(lines: number[]) { return lines.reduce((a, b) => a + b, 0); }\n');
    index('src/utils/money.ts', 'src/invoice.ts');
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('code that exists already, for a task', () => {
    it("names what the goal's words name, by the identifier or by its words side by side in any form, with where it is", () => {
        for (const goal of ['format the money on the receipt', 'the receipt needs money formatting', 'use formatMoney on the receipt']) {
            expect(existingCodeForGoal(repo, goal)?.text, goal).toBe('Already in this codebase; look here before writing your own: `formatMoney(cents: number): string` in src/utils/money.ts:2 ("Cents as dollars, for showing to a customer.").');
        }
        expect(briefingText(buildBriefing(repo, { goal: 'format the money on the receipt' }))).toContain('`formatMoney(cents: number): string` in src/utils/money.ts:2');
    });

    it('says nothing when the words are only scattered over the goal, when one word is shared, or for a goal in other words', () => {
        expect(existingCodeForGoal(repo, 'change the date format, then ask the customer again for the money')).toBeUndefined();
        expect(existingCodeForGoal(repo, 'show the money')).toBeUndefined();
        expect(existingCodeForGoal(repo, 'show the price in dollars')).toBeUndefined(); // the case it misses: another word for it
    });

    it('never names what its file no longer declares, and cites where it is now, not where the index saw it', () => {
        write('src/utils/money.ts', `// moved down\n\n\n${MONEY}`);
        expect(existingCodeForGoal(repo, 'format the money')?.text).toContain('src/utils/money.ts:5');
        write('src/utils/money.ts', 'export function toDollars() {}\n// formatMoney was here\n');
        expect(existingCodeForGoal(repo, 'format the money')).toBeUndefined();
        fs.rmSync(path.join(repo, 'src/utils/money.ts'));
        expect(existingCodeForGoal(repo, 'format the money')).toBeUndefined();
    });

    it('says nothing without an index, with a broken one, or for a name half the repository declares', () => {
        write('src/a/run.ts', 'export function runTask() {}\n');
        write('src/b/run.ts', 'export function runTask() {}\n');
        write('src/c/run.ts', 'export function runTask() {}\n');
        index('src/a/run.ts', 'src/b/run.ts', 'src/c/run.ts');
        expect(existingCodeForGoal(repo, 'run the task')).toBeUndefined();
        fs.writeFileSync(getDefaultIndexPath(repo), '{ not json');
        expect(existingCodeForGoal(repo, 'format the money')).toBeUndefined();
        fs.rmSync(getDefaultIndexPath(repo));
        expect(existingCodeForGoal(repo, 'format the money')).toBeUndefined();
    });
});

describe('code that exists already, for an edit', () => {
    const copy = (name: string) => MONEY.replace('formatMoney', name);

    it('names a helper the edit writes again: the same name, or a similar one with nearly the same body', () => {
        const same = existingCodeForEdit(repo, 'src/receipt.ts', copy('formatMoney'))!;
        expect(same.item.text).toBe('`formatMoney` looks like it exists already (the same name and nearly the same code): `formatMoney(cents: number): string` in src/utils/money.ts:2. Reuse it if it does what you need, instead of a second one.');
        const similar = existingCodeForEdit(repo, 'src/receipt.ts', copy('formatMoneyAmount'))!;
        expect(similar).toMatchObject({ planned: 'formatMoneyAmount', existing: 'formatMoney in src/utils/money.ts:2' });
        expect(similar.item.text).toContain('(nearly the same code)');
        // Private in its new file, as copies often are.
        expect(existingCodeForEdit(repo, 'src/receipt.ts', copy('formatMoney').replace('export ', ''))?.existing).toBe('formatMoney in src/utils/money.ts:2');
    });

    it('says nothing for a similar name with another body, another name for the same body, an edit of the helper itself, a test, or text that declares nothing', () => {
        const other = 'export function formatMoneyInput(input: HTMLInputElement) { input.addEventListener("blur", () => { input.value = input.value.trim(); }); }\n';
        expect(existingCodeForEdit(repo, 'src/receipt.ts', other)).toBeUndefined();
        expect(existingCodeForEdit(repo, 'src/receipt.ts', copy('toDisplayPrice'))).toBeUndefined(); // the case it misses: a copy under an unrelated name
        expect(existingCodeForEdit(repo, 'src/utils/money.ts', copy('formatMoney'))).toBeUndefined();
        expect(existingCodeForEdit(repo, 'src/receipt.test.ts', copy('formatMoney'))).toBeUndefined();
        write('src/receipt.ts', copy('formatMoney'));
        expect(existingCodeForEdit(repo, 'src/receipt.ts', copy('formatMoney'))).toBeUndefined(); // the file has it already: not new
        expect(mayDeclare('return total * 100;')).toBe(false);
        for (const text of ['const unique = <T>(items: T[]) => [...new Set(items)];', 'const pick = async (id: string) => load(id);', 'def pick(id):', 'func Pick(id string) {']) expect(mayDeclare(text), text).toBe(true);
    });

    it("is told on the file's first edit and on a later one, and recorded as a reuse suggestion", () => {
        const first = fileBriefingText(briefFile(repo, 'src/receipt.ts', { session: 's1', written: copy('formatMoney') }));
        expect(first).toMatch(/^Rigour, on this edit of src\/receipt\.ts: `formatMoney` looks like it exists already/);
        expect(briefFile(repo, 'src/receipt.ts', { session: 's1', later: true, written: 'export const TAX = 2;\n' }).items).toEqual([]);
        expect(briefFile(repo, 'src/receipt.ts', { session: 's1', later: true, written: copy('formatMoney') }).items).toHaveLength(1);
        expect(readAgentEvents(repo).filter(e => e.type === 'reuse_suggested').map(e => [e.planned, e.existing, e.action])).toEqual([
            ['formatMoney', 'formatMoney in src/utils/money.ts:2', 'WARN'], ['formatMoney', 'formatMoney in src/utils/money.ts:2', 'WARN'],
        ]);
    });

    it("comes beside the file's three items, never in place of one", () => {
        write('AGENTS.md', Array.from({ length: 4 }, (_, i) => `- Every file in \`src/\` must call \`checkStep${i}()\` before it returns a value.\n`).join('\n'));
        const items = briefFile(repo, 'src/receipt.ts', { written: copy('formatMoney') }).items;
        expect(items.map(i => i.kind)).toEqual(['rule', 'rule', 'rule', 'code']);
    });
});
