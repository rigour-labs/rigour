import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seedLessons } from '../review-learning/seed-lessons.test-support.js';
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

/** What a task is told the code already has, by name; undefined when it is told nothing of the kind. */
const named = (goal: string) => existingCodeForGoal(repo, goal).find(i => i.kind === 'code');
const likely = (goal: string) => existingCodeForGoal(repo, goal).find(i => i.kind === 'likely');

describe('code that exists already, for a task', () => {
    it('looks up the approved replacement in the current index even when the user omits its name', () => {
        const file = 'src/invoice.ts';
        seedLessons(repo, [{
            id: 'money', file, text: 'Never use `toFixed`. Use `formatMoney(cents)` to convert cents to dollars.',
            state: 'verified', promotedBy: 'person', symbols: ['invoiceTotal'], evidence: [], createdAt: '2026-01-01', updatedAt: '2026-01-01',
        }]);
        const brief = () => buildBriefing(repo, { files: [file], goal: 'Show invoiceTotal in dollars' });
        expect(brief().items).toContainEqual(expect.objectContaining({ kind: 'lesson', requirement: true }));
        expect(brief().items.find(i => i.kind === 'code')?.text).toContain('formatMoney(cents: number): string` in src/utils/money.ts:2');
        write('src/utils/money.ts', 'export const other = 1;');
        expect(brief().items.find(i => i.kind === 'code')?.text ?? '').not.toContain('formatMoney');
    });

    it("names what the goal's words name, by the identifier or by its words side by side in any form, with where it is", () => {
        for (const goal of ['format the money on the receipt', 'the receipt needs money formatting', 'use formatMoney on the receipt']) {
            expect(named(goal)?.text, goal).toBe('Already in this codebase; look here before writing your own: `formatMoney(cents: number): string` in src/utils/money.ts:2 ("Cents as dollars, for showing to a customer.").');
        }
        expect(briefingText(buildBriefing(repo, { goal: 'format the money on the receipt' }))).toContain('`formatMoney(cents: number): string` in src/utils/money.ts:2');
    });

    it('says nothing when the words are only scattered over the goal, when one word is shared, or for a goal in other words', () => {
        expect(named('change the date format, then ask the customer again for the money')).toBeUndefined();
        expect(named('show the money')).toBeUndefined();
        expect(named('show the price in dollars')).toBeUndefined();
    });

    it('lists by file what may do it under other words, as candidates to look at, and nothing when no name comes near', () => {
        expect(likely('show the price in dollars')?.text).toBe('This codebase may have it already. Candidates, by their names only and not checked; open the ones that sound right before writing your own:\n   src/utils/money.ts: formatMoney\n  ');
        expect(likely('format the money on the receipt')).toBeUndefined(); // named above, not said twice
        for (const goal of ['play a sound when a message arrives', 'fix the typo', 'ok thanks', '']) expect(existingCodeForGoal(repo, goal), goal).toEqual([]);
        const briefing = briefingText(buildBriefing(repo, { goal: 'show the price in dollars' }));
        expect(briefing).toMatch(/\d\. This codebase may have it already[^]*formatMoney\n {3}\(the code index\)/);
        fs.rmSync(path.join(repo, 'src/utils/money.ts'));
        expect(likely('show the price in dollars')).toBeUndefined();
    });

    it('never names what its file no longer declares, and cites where it is now, not where the index saw it', () => {
        write('src/utils/money.ts', `// moved down\n\n\n${MONEY}`);
        expect(named('format the money')?.text).toContain('src/utils/money.ts:5');
        write('src/utils/money.ts', 'export function toDollars() {}\n// formatMoney was here\n');
        expect(named('format the money')).toBeUndefined();
        fs.rmSync(path.join(repo, 'src/utils/money.ts'));
        expect(named('format the money')).toBeUndefined();
    });

    it('says nothing without an index, with a broken one, or for a name half the repository declares', () => {
        write('src/a/run.ts', 'export function runTask() {}\n');
        write('src/b/run.ts', 'export function runTask() {}\n');
        write('src/c/run.ts', 'export function runTask() {}\n');
        index('src/a/run.ts', 'src/b/run.ts', 'src/c/run.ts');
        expect(named('run the task')).toBeUndefined();
        fs.writeFileSync(getDefaultIndexPath(repo), '{ not json');
        expect(existingCodeForGoal(repo, 'format the money')).toEqual([]);
        fs.rmSync(getDefaultIndexPath(repo));
        expect(existingCodeForGoal(repo, 'format the money')).toEqual([]);
    });
});

describe('code that exists already, for an edit', () => {
    const copy = (name: string) => MONEY.replace('formatMoney', name);

    it('names a helper the edit writes again: the same name, or a similar one with nearly the same body', () => {
        const same = existingCodeForEdit(repo, 'src/receipt.ts', copy('formatMoney'))!;
        expect(same.item.text).toBe('`formatMoney` exists already (the same name and the same code): `formatMoney(cents: number): string` in src/utils/money.ts:2. Use that one instead of a second copy; if you are moving it, take it out there.');
        const edited = copy('formatMoneyAmount').replace("'-'", "'minus '").replace('/ 100', '/ 1000');
        const similar = existingCodeForEdit(repo, 'src/receipt.ts', edited)!;
        expect(similar).toMatchObject({ planned: 'formatMoneyAmount', existing: 'formatMoney in src/utils/money.ts:2' });
        expect(similar.item.text).toContain('(nearly the same code)');
        // Private in its new file, as copies often are.
        expect(existingCodeForEdit(repo, 'src/receipt.ts', copy('formatMoney').replace('export ', ''))?.existing).toBe('formatMoney in src/utils/money.ts:2');
    });

    it('says nothing for a similar name with another body, an edit of the helper itself, a test, or text that declares nothing', () => {
        const other = 'export function formatMoneyInput(input: HTMLInputElement) { input.addEventListener("blur", () => { input.value = input.value.trim(); }); }\n';
        expect(existingCodeForEdit(repo, 'src/receipt.ts', other)).toBeUndefined();
        expect(existingCodeForEdit(repo, 'src/utils/money.ts', copy('formatMoney'))).toBeUndefined();
        expect(existingCodeForEdit(repo, 'src/receipt.test.ts', copy('formatMoney'))).toBeUndefined();
        write('src/receipt.ts', copy('formatMoney'));
        expect(existingCodeForEdit(repo, 'src/receipt.ts', copy('formatMoney'))).toBeUndefined(); // the file has it already: not new
        expect(mayDeclare('return total * 100;')).toBe(false);
        for (const text of ['const unique = <T>(items: T[]) => [...new Set(items)];', 'const pick = async (id: string) => load(id);', 'def pick(id):', 'func Pick(id string) {', '  private pick = async () => {\n    return this.load();\n  };', '  private async pick({\n    id,\n  }: {\n    id: string;\n  }): Promise<Item> {']) expect(mayDeclare(text), text).toBe(true);
    });

    it('names a copy under any name, word for word or with its variables renamed, and says when it must be exported first', () => {
        const copied = existingCodeForEdit(repo, 'src/receipt.ts', copy('toDisplayPrice'))!;
        expect(copied.item.text).toBe('`toDisplayPrice` exists already (the same code): `formatMoney(cents: number): string` in src/utils/money.ts:2. Use that one instead of a second copy; if you are moving it, take it out there.');
        const renamed = copy('toDisplayPrice').replaceAll('cents', 'amount').replaceAll('sign', 'prefix').replaceAll("'", '"').replaceAll(';', '');
        expect(existingCodeForEdit(repo, 'src/receipt.ts', renamed)?.item.text).toContain('(the same code with other variable names)');
        write('src/utils/money.ts', MONEY.replace('export ', ''));
        index('src/utils/money.ts');
        expect(existingCodeForEdit(repo, 'src/receipt.ts', copy('toDisplayPrice'))?.item.text).toContain('It is not exported: export it, or move it where both can use it');
        // The original changed since: no longer the same code.
        write('src/utils/money.ts', MONEY.replace('100', '1000'));
        expect(existingCodeForEdit(repo, 'src/receipt.ts', copy('toDisplayPrice'))).toBeUndefined();
    });

    it('finds a copied method in a piece of a class, in each language, and stays silent for methods that only share a name', () => {
        const pieces: Array<[string, string, string]> = [
            ['src/a.ts', 'class Cart {\nBODY\n}\n', '    totalInCents(lines: Line[]): number {\n        let sum = 0;\n        for (const line of lines) { if (line.active) sum += line.price * line.quantity; }\n        return Math.round(sum);\n    }'],
            ['app/a.py', 'class Cart:\nBODY\n', '    def total_in_cents(self, lines):\n        total = 0\n        for line in lines:\n            if line.active:\n                total += line.price * line.quantity\n        return round(total)'],
            ['pkg/a.go', 'package pkg\n\nBODY\n', 'func (c *Cart) TotalInCents(lines []Line) int {\n\tsum := 0\n\tfor _, line := range lines {\n\t\tif line.Active {\n\t\t\tsum += line.Price * line.Quantity\n\t\t}\n\t}\n\treturn sum\n}'],
            ['app/a.rb', 'class Cart\nBODY\nend\n', '  def total_in_cents(lines)\n    total = 0\n    lines.each do |line|\n      total += line.price * line.quantity if line.active\n    end\n    total.round(2)\n  end'],
            ['app/A.php', '<?php\nclass Cart {\nBODY\n}\n', '    public function totalInCents(array $lines): int\n    {\n        $sum = 0;\n        foreach ($lines as $line) { if ($line->active) { $sum += $line->price * $line->quantity; } }\n        return round($sum);\n    }'],
        ];
        for (const [file, whole, body] of pieces) {
            write(file, whole.replace('BODY', () => body));
            index(file);
            const other = file.replace(/([aA])\.(\w+)$/, 'order.$2');
            const copyOf = (text: string) => text.replace(/totalInCents|total_in_cents|TotalInCents/, m => m.replace(/total/i, t => (t === 'Total' ? 'Whole' : 'whole')));
            const found = existingCodeForEdit(repo, other, copyOf(body));
            expect(found?.item.text, file).toContain('(the same code)');
            expect(found?.existing.toLowerCase(), file).toContain(file.toLowerCase());
            expect(existingCodeForEdit(repo, other, copyOf(body).replace(/\bline\b/g, 'row').replace(/\blines\b/g, 'items'))?.item.text, file).toContain('other variable names');
        }
        // The same method name in another class, with its own code.
        write('src/a.ts', pieces[0][1].replace('BODY', () => pieces[0][2]).replace('class', 'export class'));
        index('src/a.ts');
        expect(existingCodeForEdit(repo, 'src/order.ts', '    totalInCents(): number {\n        return this.quote.then(q => q.grossAmount - q.discountAmount).catch(() => this.fallbackTotal);\n    }')).toBeUndefined();
    });

    it("is told on the file's first edit and on a later one, and recorded as a reuse suggestion", () => {
        const first = fileBriefingText(briefFile(repo, 'src/receipt.ts', { session: 's1', written: copy('formatMoney') }));
        expect(first).toMatch(/^Rigour, on this edit of src\/receipt\.ts: `formatMoney` exists already/);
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
