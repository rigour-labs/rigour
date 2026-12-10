import { describe, expect, it } from 'vitest';
import { egressPlan, type EgressInput } from './egress-plan.js';

const BASE: EgressInput = { env: {}, reviewers: ['claude'], reviewerEnabled: true, registryCheck: { enabled: false }, telemetry: false };
const byWhat = (lines: Array<{ what: string }>, start: string) => lines.find(l => l.what.startsWith(start));

describe("rigour doctor's egress plan", () => {
    it("lists Rigour's own calls, each reviewer CLI's endpoint and the team database, with their state", () => {
        const plan = egressPlan({ ...BASE, env: { CI: '' } });
        expect(plan.offline).toBe(false);
        expect(byWhat(plan.lines, 'Update check')).toMatchObject({ address: 'registry.npmjs.org', state: 'on' });
        expect(byWhat(plan.lines, 'Telemetry')).toMatchObject({ state: 'off', note: 'not opted in' });
        expect(byWhat(plan.lines, 'Hugging Face')).toMatchObject({ address: 'https://huggingface.co', state: 'on' });
        expect(byWhat(plan.lines, 'Deprecated-dependencies')).toMatchObject({ state: 'off' });
        expect(byWhat(plan.lines, 'claude')).toMatchObject({ group: 'reviewer', address: 'api.anthropic.com', state: 'on' });
        expect(byWhat(plan.lines, 'Team PostgreSQL')).toMatchObject({ state: 'off', address: '(not configured)' });
        // What offline would refuse, said while it is off.
        expect(plan.refusedOffline.map(l => l.what)).toEqual(expect.arrayContaining(['llama.cpp engine download', 'claude']));
        expect(byWhat(plan.lines, 'claude')).toMatchObject({ source: "claude's own settings: Claude Code default" });
        expect(byWhat(plan.lines, 'Update check')).toMatchObject({ source: "Rigour's default" });
    });

    it('offline: the update check and telemetry off, unconfigured addresses refused with the setting that allows them, configured ones on', () => {
        const plan = egressPlan({
            ...BASE,
            env: { RIGOUR_OFFLINE: '1', HF_ENDPOINT: 'https://hf-mirror.internal/', ANTHROPIC_BASE_URL: 'https://llm-gateway.internal' },
            apiJudgeUrl: 'https://llm-gateway.internal/v1',
            registryCheck: { enabled: true },
            teamDatabaseUrl: 'postgres://rigour:hunter2@db.internal:5432/rigour?sslmode=require',
        });
        expect(plan.offline).toBe(true);
        expect(byWhat(plan.lines, 'Update check')).toMatchObject({ state: 'off', note: 'RIGOUR_OFFLINE=1' });
        expect(byWhat(plan.lines, 'Telemetry')).toMatchObject({ state: 'off' });
        expect(byWhat(plan.lines, 'Hugging Face')).toMatchObject({ address: 'https://hf-mirror.internal', state: 'on' });
        expect(byWhat(plan.lines, 'Deprecated-dependencies')).toMatchObject({ state: 'refused', note: expect.stringContaining('set gates.deprecated_dependencies.registry') });
        expect(byWhat(plan.lines, '--deep')).toMatchObject({ state: 'refused', note: expect.stringContaining('--api-base-url') });
        expect(byWhat(plan.lines, 'API judge')).toMatchObject({ address: 'https://llm-gateway.internal/v1', state: 'on', source: expect.stringContaining("this checkout's rigour.yml; offline, it is used only when the base's rigour.yml has the same value (a review's base, or in CI the pull request's target or default branch)") });
        expect(byWhat(plan.lines, 'Hugging Face')).toMatchObject({ source: 'HF_ENDPOINT' });
        expect(byWhat(plan.lines, 'GitHub API')).toMatchObject({ state: 'refused' });
        expect(byWhat(plan.lines, 'gh (')).toMatchObject({ address: 'github.com', state: 'refused', note: expect.stringContaining('go on without pull request context') });
        for (const tool of ['`rigour setup`', 'Agent hooks and the MCP server', '`rigour demo --repo']) {
            expect(byWhat(plan.lines, tool), tool).toMatchObject({ group: 'tools', state: 'on', note: expect.stringContaining('not refused under RIGOUR_OFFLINE=1') });
        }
        const enterprise = egressPlan({ ...BASE, env: { RIGOUR_OFFLINE: '1', GH_HOST: 'github.internal', GITHUB_API_URL: 'https://github.internal/api/v3' } });
        expect(byWhat(enterprise.lines, 'gh (')).toMatchObject({ address: 'github.internal', state: 'on' });
        expect(byWhat(enterprise.lines, 'GitHub API')).toMatchObject({ address: 'https://github.internal/api/v3', state: 'on' });
        expect(byWhat(plan.lines, 'claude')).toMatchObject({ address: 'https://llm-gateway.internal', state: 'on' });
        expect(byWhat(plan.lines, 'Team PostgreSQL')).toMatchObject({ address: 'db.internal:5432', state: 'on' });
        expect(JSON.stringify(plan)).not.toContain('hunter2');
    });

    it('never shows credentials in a configured URL', () => {
        const plan = egressPlan({ ...BASE, env: { ANTHROPIC_BASE_URL: 'https://user:s3cret@llm-gateway.internal/?key=k' }, apiJudgeUrl: 'https://a:b@llm-gateway.internal/v1?token=t' });
        expect(JSON.stringify(plan)).not.toMatch(/s3cret|token=|key=|a:b@/);
        const team = egressPlan({ ...BASE, teamDatabaseUrl: 'postgres://u:p@db.internal/rigour' }).lines.find(l => l.group === 'team');
        expect(team?.address).toBe('db.internal');
    });

    it('says a reviewer CLI is off when the reviewer is off', () => {
        expect(byWhat(egressPlan({ ...BASE, reviewerEnabled: false }).lines, 'claude')).toMatchObject({ state: 'off', note: 'review.reviewer.enabled is false' });
    });
});
