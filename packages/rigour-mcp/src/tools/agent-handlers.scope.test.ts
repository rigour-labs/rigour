import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { assertWritesInScope, issueExactScopeGrant, revokeExactScopeGrant, runHookChecker } from '@rigour-labs/core';
import { handleAgentRegister } from './agent-handlers.js';
import { handleCheckPattern } from './pattern-handlers.js';

vi.mock('../utils/config.js', () => ({ logStudioEvent: vi.fn() }));

const agent = 'release-session';
const approved = ['.github/workflows/sca.yml', '.github/dependabot.yml'];
const otherWorkflow = '.github/workflows/publish.yml';
const ordinaryFile = 'Jenkinsfile.cbci';

describe('exact operator grants', () => {
    let root: string;
    let cwd: string;
    let key: string;
    const register = (paths: string[], agentId = agent, worktree = cwd) => handleAgentRegister(worktree, agentId, paths, 'register');
    const check = (files: string[], agentId = agent) => runHookChecker({ cwd, files, agentId, stateless: true });

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'rigour-exact-scope-'));
        cwd = path.join(root, 'repo');
        vi.stubEnv('RIGOUR_HOME', path.join(root, 'home'));
        vi.stubEnv('RIGOUR_ALLOW_AGENT_SCOPE_AUTHORITY', undefined);
        vi.stubEnv('RIGOUR_AGENT_ID', agent);
        vi.stubEnv('RIGOUR_SCOPE_SESSION_KEY', undefined);
        for (const file of [...approved, otherWorkflow, ordinaryFile]) await fs.outputFile(path.join(cwd, file), 'name: Workflow\n');
        await fs.writeFile(path.join(cwd, 'rigour.yml'), 'version: 1\ngates:\n  safety:\n    protected_paths:\n      - ".github/**"\n');
        key = await issueExactScopeGrant(cwd, { agentId: agent, paths: approved, ttlMs: 60_000 });
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        await fs.remove(root);
    });

    it('requires the session key as well as the agent id and exact files', async () => {
        await fs.outputJson(path.join(cwd, '.rigour/operator-scopes.json'), { agents: { [agent]: approved } });
        expect((await register(approved)).isError).toBe(true);
        vi.stubEnv('RIGOUR_SCOPE_SESSION_KEY', key);
        expect((await register(approved)).isError).toBeUndefined();
        expect((await check(approved)).status).toBe('pass');
        expect((await runHookChecker({ cwd, files: approved, agentId: agent })).status).toBe('pass');
        expect((await handleCheckPattern(cwd, 'build workflow', undefined, undefined, approved[0])).content[0].text).not.toContain('BLOCKED');
        for (const claim of [otherWorkflow, ordinaryFile, '.github/workflows/*', '**/*', './' + approved[0], approved[0] + '.bak']) {
            expect((await register([claim])).isError).toBe(true);
        }
        expect((await register(approved, 'another-agent')).isError).toBe(true);
        expect((await register(approved, agent, path.join(root, 'another-worktree'))).isError).toBe(true);
        expect((await check([otherWorkflow, ordinaryFile])).failures.map(f => f.file)).toEqual([otherWorkflow, ordinaryFile]);
        expect((await check(approved, 'another-agent')).status).toBe('fail');

        vi.stubEnv('RIGOUR_SCOPE_SESSION_KEY', undefined);
        expect((await check(approved)).status).toBe('fail');
        expect((await assertWritesInScope(cwd, approved, agent)).decision).toBe('scope-violation');
        expect((await handleCheckPattern(cwd, 'build workflow', undefined, undefined, approved[0])).content[0].text).toContain('BLOCKED');
    });

    it('rechecks expiry, revocation, and a new session after registration', async () => {
        const now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        vi.stubEnv('RIGOUR_SCOPE_SESSION_KEY', key);
        expect((await register(approved)).isError).toBeUndefined();
        expect((await assertWritesInScope(cwd, approved, agent)).decision).toBe('allow');
        clock.mockReturnValue(now + 61_000);
        expect((await assertWritesInScope(cwd, approved, agent)).decision).toBe('scope-violation');
        expect((await register(approved)).isError).toBe(true);

        const newKey = await issueExactScopeGrant(cwd, { agentId: agent, paths: approved, ttlMs: 60_000 });
        vi.stubEnv('RIGOUR_SCOPE_SESSION_KEY', newKey);
        expect((await check(approved)).status).toBe('fail');
        expect((await register(approved)).isError).toBeUndefined();
        await revokeExactScopeGrant(cwd, newKey);
        await fs.writeFile(path.join(cwd, 'rigour.yml'), 'version: 1\nignore:\n  - ".github/**"\n');
        expect((await check(approved)).status).toBe('fail');
    });

    it('rejects wildcard grants and a granted path replaced by a filesystem link', async () => {
        await expect(issueExactScopeGrant(cwd, { agentId: agent, paths: ['.github/workflows/*.yml'], ttlMs: 60_000 })).rejects.toThrow('exact');
        vi.stubEnv('RIGOUR_SCOPE_SESSION_KEY', key);
        await register(approved);
        const file = path.join(cwd, approved[0]);
        await fs.remove(file);
        await fs.link(path.join(cwd, otherWorkflow), file);
        expect((await check([approved[0]])).status).toBe('fail');
    });

    it.each([false, true])('refuses checkout-local storage with a path alias: %s', async aliased => {
        const alias = path.join(root, 'repo-alias');
        if (aliased) await fs.symlink(cwd, alias, 'junction');
        vi.stubEnv('RIGOUR_HOME', path.join(aliased ? alias : cwd, 'operator'));
        await expect(issueExactScopeGrant(cwd, { agentId: agent, paths: approved, ttlMs: 60_000 }))
            .rejects.toThrow('outside the worktree');
        expect(await fs.pathExists(path.join(cwd, 'operator'))).toBe(false);
    });

    it('supports ordinary task files alongside sensitive files and respects the operator allowlist', async () => {
        const paths = [...approved, ordinaryFile];
        const mixedKey = await issueExactScopeGrant(cwd, { agentId: agent, paths, ttlMs: 60_000 });
        vi.stubEnv('RIGOUR_SCOPE_SESSION_KEY', mixedKey);
        const allowlist = path.join(cwd, '.rigour/operator-scopes.json');
        await fs.outputJson(allowlist, { agents: { [agent]: [...approved, 'Jenkinsfile'] } });
        expect((await register(paths)).isError).toBe(true);
        await fs.outputJson(allowlist, { agents: { [agent]: paths } });
        expect((await register(paths)).isError).toBeUndefined();
        expect((await check(paths)).status).toBe('pass');
    });

    it('preserves normal self-registration with globs', async () => {
        expect((await register(['src/**'])).isError).toBeUndefined();
    });
});
