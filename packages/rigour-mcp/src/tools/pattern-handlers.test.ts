import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDefaultIndexPath, PatternIndexer, savePatternIndex } from '@rigour-labs/core/pattern-index';
import { handleCheckPattern } from './pattern-handlers.js';

let cwd: string;
const MONEY = 'export function formatMoney(cents: number): string {\n  const whole = Math.floor(cents / 100);\n  const rest = String(cents % 100).padStart(2, "0");\n  return `$${whole}.${rest}`;\n}\n';
const answer = async (query: Parameters<typeof handleCheckPattern>[1]) => (await handleCheckPattern(cwd, query)).content[0].text;

beforeEach(async () => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'check-pattern-'));
    fs.mkdirSync(path.join(cwd, 'src'));
    fs.writeFileSync(path.join(cwd, 'src/money.ts'), MONEY);
    await savePatternIndex(await new PatternIndexer(cwd).buildIndex(), getDefaultIndexPath(cwd));
});
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('rigour_check_pattern, without the on-device model', () => {
    it('finds the drafted code under any name', async () => {
        const text = await answer({ name: 'toDisplay', file: 'src/receipt.ts', code: MONEY.replace('formatMoney', 'toDisplay').replaceAll('cents', 'amount') });
        expect(text).toContain('PATTERN REINVENTION DETECTED');
        expect(text).toContain('"formatMoney" in src/money.ts:1 (code, 100%)');
        expect(text).toContain('RECOMMENDED ACTION: STOP and REUSE');
    });

    it('never calls a function unique by its name alone: it lists what may do it, or says how it looked', async () => {
        const text = await answer({ name: 'showPrice', intent: 'show a price in dollars' });
        expect(text).toContain('- src/money.ts: formatMoney');
        expect(text).toContain('RECOMMENDED ACTION: Open the ones that sound right');
        const none = await answer({ name: 'playSound', intent: 'play a sound' });
        expect(none).toContain('No existing code found for "playSound", by its name and words');
        expect(none).not.toMatch(/unique/);
    });
});
