import { describe, expect, it } from 'vitest';
import { clipAtWord, findingSummary } from './finding-text.js';

const CLIP_AT = 160;

describe('finding text in a terminal', () => {
    it('keeps the whole first sentence, even past 120 characters', () => {
        const sentence = 'The value read from req.query.page reaches the SQL offset without a bound, so one request can ask the database for every row it holds.';
        expect(sentence.length).toBeGreaterThan(120);
        expect(sentence.length).toBeLessThanOrEqual(CLIP_AT);
        expect(findingSummary(`${sentence} Add a maximum.\n  at src/a.ts:3`)).toBe(sentence);
    });

    it('cuts a sentence past 160 characters at a word, with an ellipsis', () => {
        const long = `${'word '.repeat(40)}end.`;
        const shown = clipAtWord(long);
        expect(shown.length).toBeLessThanOrEqual(CLIP_AT);
        expect(shown.endsWith('word…')).toBe(true);
    });

    it('never ends a sentence inside a code span or at a dotted name', () => {
        expect(findingSummary('Calling `a.b. c` here leaks. Fix it.')).toBe('Calling `a.b. c` here leaks.');
        expect(findingSummary('config.timeout is never read. Remove it.')).toBe('config.timeout is never read.');
    });

    it('cuts one very long word rather than showing nothing', () => {
        const shown = clipAtWord('x'.repeat(300), 20);
        expect(shown).toBe(`${'x'.repeat(19)}…`);
    });
});
