import { describe, expect, it } from 'vitest';
import { localTier, MODELS } from './types.js';

describe('local model tiers', () => {
    it('picks max over pro over the lite default', () => {
        expect(localTier({})).toBe('lite');
        expect(localTier({ pro: true })).toBe('deep');
        expect(localTier({ max: true })).toBe('max');
        expect(localTier({ max: true, pro: true })).toBe('max');
    });

    it('does not ship any model choices', () => {
        expect(MODELS).toEqual({});
    });
});
