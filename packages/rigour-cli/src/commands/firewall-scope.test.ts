import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readExactScopeGrant } from '@rigour-labs/core';
import { createFirewallCommand } from './firewall.js';

let fixture: string;

beforeEach(async () => {
    fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'rigour-scope-command-'));
});

afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fs.remove(fixture);
});

it('issues and revokes an approval through the host JSON interface', async () => {
    const worktree = path.join(fixture, 'worktree');
    const agentId = 'approved-agent';
    const files = ['.github/workflows/sca.yml', '.github/dependabot.yml'];
    await fs.ensureDir(worktree);
    vi.spyOn(process, 'cwd').mockReturnValue(worktree);
    vi.stubEnv('RIGOUR_HOME', path.join(fixture, 'operator'));
    vi.stubEnv('RIGOUR_AGENT_ID', agentId);
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createFirewallCommand().parseAsync(['scope-grant', '--agent', agentId, '--paths', ...files, '--json'], { from: 'user' });
    expect(output).toHaveBeenCalledTimes(1);
    const { sessionKey } = JSON.parse(output.mock.calls[0][0]);
    expect(sessionKey).toMatch(/^[a-f0-9]{64}$/);
    vi.stubEnv('RIGOUR_SCOPE_SESSION_KEY', sessionKey);
    expect(readExactScopeGrant(worktree, agentId)?.paths).toEqual(files);

    output.mockClear();
    await createFirewallCommand().parseAsync(['scope-revoke', '--json'], { from: 'user' });
    expect(output.mock.calls).toEqual([[JSON.stringify({ revoked: true })]]);
    expect(readExactScopeGrant(worktree, agentId)).toBeUndefined();
});
