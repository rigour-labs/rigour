import { describe, expect, it } from 'vitest';
import { unjudgedSummary } from './unjudged.js';

describe('the line saying what was not judged', () => {
    it('names one reason plainly, and counts each of several after it', () => {
        expect(unjudgedSummary([{ reason: 'shape' }])).toBe('1 write not judged: rows built elsewhere');
        expect(unjudgedSummary([{ reason: 'limit', note: 'importers not searched: git ran past the time allowed' }, { reason: 'shape' }, { reason: 'shape' }]))
            .toBe('3 writes not judged: importers not searched: git ran past the time allowed (1); rows built elsewhere (2)');
    });
});
