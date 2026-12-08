import { describe, expect, it } from 'vitest';
import { sharedBotWarning, sharedTrustedBots } from './shared-bots.js';

describe('trusted bots on a shared login', () => {
    it('names a login every workflow posts as, whatever its case, with or without a marker', () => {
        expect(sharedTrustedBots([{ login: 'acme-review[bot]', marker: '<!-- acme -->' }, { login: 'GitHub-Actions[bot]' }, { login: 'github-actions', marker: 'x' }]))
            .toEqual(['GitHub-Actions[bot]', 'github-actions']);
        expect(sharedTrustedBots([])).toEqual([]);
        expect(sharedTrustedBots(undefined)).toEqual([]);
    });

    it('says why, and that its points stay candidates', () => {
        const text = sharedBotWarning('github-actions[bot]');
        expect(text).toContain('review.trusted_bots lists github-actions[bot]');
        expect(text).toContain('anyone who can run a workflow');
        expect(text).toContain('candidates');
    });
});
