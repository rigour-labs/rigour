import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { issueExactScopeGrant, readExactScopeGrant, revokeExactScopeGrant } from './exact-scope-grant.js';
import { evaluateWriteScope, validateAgentClaimedScope } from './scope-enforcement.js';

const agentId = 'approved-session';
const files = ['.github/workflows/sca.yml', '.github/dependabot.yml'];

describe('operator scope grants in core', () => {
    let fixture: string;
    let cwd: string;

    beforeEach(async () => {
        fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'rigour-core-scope-'));
        cwd = path.join(fixture, 'checkout');
        await fs.ensureDir(cwd);
        vi.stubEnv('RIGOUR_HOME', path.join(fixture, 'operator'));
        vi.stubEnv('RIGOUR_AGENT_ID', agentId);
        vi.stubEnv('RIGOUR_SCOPE_SESSION_KEY', undefined);
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        await fs.remove(fixture);
    });

    it('accepts only listed literal paths and rejects reserved or ambiguous paths at issuance', async () => {
        const rejected = ['.github/**', './.github/dependabot.yml', '.github/../rigour.yml', '.rigour/operator-scopes.json', '.git/config'];
        for (const file of rejected) {
            await expect(issueExactScopeGrant(cwd, { agentId, paths: [file], ttlMs: 60_000 })).rejects.toThrow('exact');
        }
        await expect(issueExactScopeGrant(cwd, { agentId, paths: files, ttlMs: 0 })).rejects.toThrow('TTL');

        expect(validateAgentClaimedScope(files, files).ok).toBe(true);
        expect(validateAgentClaimedScope(['.github/dependabot.yml.bak'], files).ok).toBe(false);
        expect(validateAgentClaimedScope(['Jenkinsfile.cbci'], files).ok).toBe(false);
    });

    it('checks the live grant, session, claim, expiry, and revocation on writes', async () => {
        const now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        const key = await issueExactScopeGrant(cwd, { agentId, paths: files, ttlMs: 1_000 });
        vi.stubEnv('RIGOUR_SCOPE_SESSION_KEY', key);
        const grant = readExactScopeGrant(cwd, agentId);
        expect(grant?.paths).toEqual(files);
        const scopes = [{ agentId, taskScope: [files[0]], scopeGrantRef: grant!.reference }];
        const check = (file: string) => evaluateWriteScope(cwd, file, scopes, agentId).ruleId;

        expect(check(files[0])).toBe('scope.operator-grant');
        expect(check(files[1])).toBe('scope.operator-grant-required');
        vi.stubEnv('RIGOUR_SCOPE_SESSION_KEY', undefined);
        expect(check(files[0])).toBe('scope.operator-grant-required');
        vi.stubEnv('RIGOUR_SCOPE_SESSION_KEY', key);

        clock.mockReturnValue(now + 1_000);
        expect(check(files[0])).toBe('scope.operator-grant-required');
        clock.mockReturnValue(now);
        await revokeExactScopeGrant(cwd, key);
        expect(check(files[0])).toBe('scope.operator-grant-required');
    });

    it('refuses a storage directory reached through a worktree alias', async () => {
        const alias = path.join(fixture, 'checkout-alias');
        await fs.symlink(cwd, alias, 'junction');
        vi.stubEnv('RIGOUR_HOME', path.join(alias, 'operator'));
        await expect(issueExactScopeGrant(cwd, { agentId, paths: files, ttlMs: 60_000 })).rejects.toThrow('outside the worktree');
        expect(await fs.pathExists(path.join(cwd, 'operator'))).toBe(false);
    });

    it('denies an approved file that later becomes a filesystem alias', async () => {
        const file = path.join(cwd, files[1]);
        await fs.outputFile(file, 'updates: []');
        const key = await issueExactScopeGrant(cwd, { agentId, paths: files, ttlMs: 60_000 });
        vi.stubEnv('RIGOUR_SCOPE_SESSION_KEY', key);
        const grant = readExactScopeGrant(cwd, agentId);
        const scopes = [{ agentId, taskScope: files, scopeGrantRef: grant!.reference }];
        await fs.link(file, path.join(cwd, 'other.yml'));
        expect(evaluateWriteScope(cwd, files[1], scopes, agentId).ruleId).toBe('scope.operator-grant-required');
    });
});
