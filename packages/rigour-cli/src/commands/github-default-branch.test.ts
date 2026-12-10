import { describe, expect, it, vi } from 'vitest';
import { detectDefaultBranch, isSafeBranchName } from './github-default-branch.js';
import type { Run } from './setup-github.js';

/** git and gh answered from a table: a missing entry fails, as a missing tool or an unset origin/HEAD would. */
function answers(git: string | null, gh: string | null): { run: Run; asked: string[] } {
    const asked: string[] = [];
    const run: Run = (cmd) => {
        asked.push(cmd);
        const out = cmd === 'git' ? git : gh;
        return out === null ? { code: 1, stdout: '', stderr: 'no' } : { code: 0, stdout: `${out}\n`, stderr: '' };
    };
    return { run, asked };
}

describe('the default branch setup writes into the learn workflow', () => {
    it('accepts plain branch names only', () => {
        for (const ok of ['main', 'master', 'trunk', 'release/2.x', 'dev_a', 'v1.2']) expect(isSafeBranchName(ok)).toBe(true);
        for (const bad of ['', 'main\n  evil: true', 'feat/*', 'rel+1', "it's", 'a b', '-main', 'main/', 'a..b', 'a//b', 'x.lock', '[main]', '${{ github.token }}', 'é']) {
            expect(isSafeBranchName(bad)).toBe(false);
        }
    });

    it("takes origin/HEAD first and does not ask gh", () => {
        const { run, asked } = answers('origin/trunk', 'main');
        expect(detectDefaultBranch('.', run)).toEqual({ ok: true, branch: 'trunk', source: 'origin/HEAD' });
        expect(asked).toEqual(['git']);
    });

    it('asks gh when git does not know, and assumes main, saying so, when neither answers', () => {
        expect(detectDefaultBranch('.', answers(null, 'develop').run)).toEqual({ ok: true, branch: 'develop', source: 'gh' });
        expect(detectDefaultBranch('.', answers(null, null).run)).toEqual({ ok: true, branch: 'main', source: 'assumed' });
        expect(detectDefaultBranch('.', answers(null, '').run)).toEqual({ ok: true, branch: 'main', source: 'assumed' });
    });

    it('offline, does not ask gh: main is assumed, and said', () => {
        vi.stubEnv('RIGOUR_OFFLINE', '1');
        vi.stubEnv('GH_HOST', '');
        vi.stubEnv('GITHUB_API_URL', '');
        try {
            expect(detectDefaultBranch('.', answers(null, 'develop').run)).toEqual({ ok: true, branch: 'main', source: 'assumed' });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('refuses a name it cannot write safely rather than guessing another', () => {
        const refused = detectDefaultBranch('.', answers('origin/rel+1', 'main').run);
        expect(refused.ok).toBe(false);
        expect(!refused.ok && refused.reason).toMatch(/"rel\+1" \(from origin\/HEAD\) is not a plain branch name/);
        expect(detectDefaultBranch('.', answers(null, 'feat/*').run).ok).toBe(false);
    });
});
