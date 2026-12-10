import fs from 'fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../../types/index.js';
import { runReviewer } from '../reviewer.js';
import { defaultExec } from './exec.js';
import { installFakeJudges, makeRepo, type FakeJudges } from './__tests__/judge-fakes.js';

let repo: string;
let judges: FakeJudges;
beforeEach(() => {
    judges = installFakeJudges();
    repo = makeRepo({ 'AGENTS.md': '# Rules\n' });
});
afterEach(() => {
    vi.unstubAllEnvs();
    judges.remove();
    fs.rmSync(repo, { recursive: true, force: true });
});

const config = ConfigSchema.parse({ version: 1, review: { coverage: false, reviewer: { enabled: true, reviewers: ['claude'] } } });
const review = () => runReviewer(repo, 'main', config, defaultExec, () => undefined, { blind: true, force: true });

describe('the reviewer under RIGOUR_OFFLINE=1', () => {
    it("runs no claude judge that would call Anthropic's public API, and says why and how to fix it", async () => {
        vi.stubEnv('RIGOUR_OFFLINE', '1');
        vi.stubEnv('ANTHROPIC_BASE_URL', '');
        vi.stubEnv('CLAUDE_CODE_USE_BEDROCK', '');
        vi.stubEnv('CLAUDE_CODE_USE_VERTEX', '');
        vi.stubEnv('CLAUDE_CODE_USE_FOUNDRY', '');
        const result = await review();
        expect(result.outcome).toBe('unavailable');
        expect(result.reason).toContain('claude: RIGOUR_OFFLINE=1: not contacting api.anthropic.com; set ANTHROPIC_BASE_URL to your gateway');
        expect(judges.runs()).toEqual([]);
    });

    it('reviews without pull request context when GitHub is not configured, and says so', async () => {
        vi.stubEnv('RIGOUR_OFFLINE', '1');
        vi.stubEnv('ANTHROPIC_BASE_URL', 'https://llm-gateway.internal/anthropic');
        vi.stubEnv('GH_HOST', '');
        vi.stubEnv('GITHUB_API_URL', '');
        const said: string[] = [];
        const result = await runReviewer(repo, 'main', config, defaultExec, line => said.push(line), { force: true });
        expect(result.outcome).toBe('passed');
        expect(result.mode?.caveats).toContain('no pull request, description or human review was read: RIGOUR_OFFLINE=1: not contacting github.com; set GH_HOST to your GitHub Enterprise host (gh uses it, else origin\'s host)');
        expect(said.join('\n')).toContain('no pull request context read (RIGOUR_OFFLINE=1: not contacting github.com');
    });

    it('runs a claude judge pointed at a gateway', async () => {
        vi.stubEnv('RIGOUR_OFFLINE', '1');
        vi.stubEnv('ANTHROPIC_BASE_URL', 'https://llm-gateway.internal/anthropic');
        expect((await review()).outcome).toBe('passed');
        expect(judges.runs()).toHaveLength(1);
    });
});
