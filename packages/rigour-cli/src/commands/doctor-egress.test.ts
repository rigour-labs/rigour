import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { printEgress } from './doctor-egress.js';

const strip = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, '');

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

/** What `rigour doctor` prints for a repository whose rigour.yml is `yml`, without colour. */
async function printed(yml: string): Promise<string[]> {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-egress-'));
    try {
        fs.writeFileSync(path.join(repo, 'rigour.yml'), yml);
        vi.stubEnv('RIGOUR_TEAM_DATABASE_URL', '');
        const lines: string[] = [];
        vi.spyOn(console, 'log').mockImplementation((line?: unknown) => { lines.push(strip(String(line ?? ''))); });
        await printEgress(repo);
        return lines;
    } finally {
        fs.rmSync(repo, { recursive: true, force: true });
    }
}

describe("rigour doctor's network section", () => {
    it('shows the possible automatic rule check even when full review is off', async () => {
        vi.stubEnv('RIGOUR_OFFLINE', '');
        const shown = await printed('version: 1\n');
        expect(shown.some(line => line.includes('● claude:'))).toBe(true);
        expect(shown.join('\n')).toContain('unresolved must rules');
        const disabled = await printed('version: 1\ngates:\n  team_rules:\n    enabled: false\n');
        expect(disabled.some(line => line.includes('○ claude:'))).toBe(true);
        expect(disabled.join('\n')).not.toContain('unresolved must rules');
    });

    it('says whether offline is on, groups the addresses, and what offline would refuse', async () => {
        for (const name of ['RIGOUR_OFFLINE', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) vi.stubEnv(name, '');
        const text = await printed('version: 1\nreview:\n  reviewer:\n    enabled: true\n    reviewers: [claude]\n');
        expect(text[0]).toBe('Network');
        expect(text[1]).toMatch(/^ {2}Offline mode: off {4}Proxy: no proxy variable set$/);
        expect(text).toEqual(expect.arrayContaining(["  Rigour's own calls", '  Reviewer CLIs (their own calls)', '  Team database']));
        expect(text).toContain("  ● claude: api.anthropic.com (the vendor's public API; from claude's own settings: Claude Code default)");
        const refuse = text.find(line => line.includes('RIGOUR_OFFLINE=1 would refuse: '));
        expect(refuse).toContain('claude');
    });

    it("reads the repository's rigour.yml and the environment, and prints no credential", async () => {
        vi.stubEnv('RIGOUR_OFFLINE', '1');
        vi.stubEnv('RIGOUR_UPDATE_CHECK', '');
        const text = (await printed('version: 1\nreview:\n  reviewer:\n    enabled: true\n    reviewers: [api]\n    api:\n      url: https://user:pw@llm-gateway.internal/v1?key=k\n      model: some-model\n')).join('\n');
        expect(text).toContain('Offline mode: on (RIGOUR_OFFLINE=1)');
        expect(text).toContain("● API judge (review.reviewer.api.url): https://llm-gateway.internal/v1 (each review that names api; from this checkout's rigour.yml;");
        expect(text).toContain("○ Update check: registry.npmjs.org (RIGOUR_OFFLINE=1; from Rigour's default)");
        expect(text).toContain("✕ llama.cpp engine download: github.com (refused under RIGOUR_OFFLINE=1; install llama-cli on PATH; from Rigour's default)");
        expect(text).not.toMatch(/user:pw|key=k/);
        expect(text).not.toContain('would refuse');
    });
});
