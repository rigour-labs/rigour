import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ghHost, ghOfflineRefusal, githubApiOfflineRefusal, originOfflineRefusal } from './github-offline.js';
import { defaultExec } from '../review/reviewer/exec.js';
import { egressPlan } from './egress-plan.js';

const ON = { RIGOUR_OFFLINE: '1' };
const made: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

/** A repository whose origin is `remote` (or none). */
function repoWith(remote?: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-host-'));
    made.push(dir);
    execFileSync('git', ['init', '-q'], { cwd: dir });
    if (remote) execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: dir });
    return dir;
}

describe('GitHub under RIGOUR_OFFLINE=1, judged by the host each call reaches', () => {
    it("gh: GH_HOST, else origin's host, else github.com; GITHUB_API_URL never counts for it", () => {
        const publicRepo = repoWith('git@github.com:acme/app.git');
        const enterpriseRepo = repoWith('https://github.internal/acme/app.git');
        const bare = repoWith();
        expect(ghOfflineRefusal(['pr', 'view'], publicRepo, ON)).toBe('RIGOUR_OFFLINE=1: not contacting github.com; set GH_HOST to your GitHub Enterprise host');
        // gh api does not follow the remotes: without GH_HOST it reaches github.com.
        expect(ghOfflineRefusal(['api', 'repos/{owner}/{repo}/pulls'], enterpriseRepo, ON)).toBeTruthy();
        expect(ghOfflineRefusal(['api', 'repos/{owner}/{repo}/pulls'], enterpriseRepo, { ...ON, GH_HOST: 'github.internal' })).toBeUndefined();
        // gh may pick upstream over origin: a remote's host counts only when every remote reaches it.
        const forked = repoWith('https://github.internal/acme/app.git');
        execFileSync('git', ['remote', 'add', 'upstream', 'https://github.com/acme/app.git'], { cwd: forked });
        expect(ghOfflineRefusal(['pr', 'view'], forked, ON)).toBeTruthy();
        expect(ghOfflineRefusal(['pr', 'view'], enterpriseRepo, ON)).toBeUndefined();
        expect(ghOfflineRefusal(['pr', 'view'], bare, ON)).toBeTruthy(); // no origin: gh's default, github.com
        expect(ghOfflineRefusal(['pr', 'view'], publicRepo, { ...ON, GH_HOST: 'github.internal' })).toBeUndefined();
        expect(ghOfflineRefusal(['pr', 'view'], publicRepo, { ...ON, GITHUB_API_URL: 'https://github.internal/api/v3' })).toBeTruthy();
        expect(ghOfflineRefusal(['auth', 'token'], publicRepo, ON)).toBeUndefined(); // no network
        expect(ghOfflineRefusal(['pr', 'view'], publicRepo, {})).toBeUndefined(); // offline off
        expect(ghHost(enterpriseRepo, {})).toBe('github.internal');
    });

    it("reads an SSH alias as ssh does, and refuses one ssh cannot resolve: never an enterprise host on trust", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssh-config-'));
        made.push(dir);
        fs.writeFileSync(path.join(dir, 'config'), 'Host work-forge-alias\n  HostName github.internal\nHost public-forge-alias\n  HostName github.com\n');
        vi.stubEnv('RIGOUR_SSH_CONFIG', path.join(dir, 'config'));
        expect(ghOfflineRefusal(['pr'], repoWith('git@work-forge-alias:acme/app.git'), ON)).toBeUndefined();
        expect(ghOfflineRefusal(['pr'], repoWith('ssh://git@public-forge-alias:22/acme/app.git'), ON)).toContain('not contacting github.com');
        // ssh cannot answer (here: a config it cannot read): the host is unknown, so refused.
        vi.stubEnv('RIGOUR_SSH_CONFIG', path.join(dir, 'no-such-config'));
        expect(ghOfflineRefusal(['pr'], repoWith('git@unresolved-forge-alias:acme/app.git'), ON)).toContain('not contacting github.com');
        expect(originOfflineRefusal(repoWith('git@unresolved-forge-alias:acme/app.git'), ON)).toContain('not contacting github.com');
    });

    it('the GitHub API: GITHUB_API_URL, else api.github.com; GH_HOST never counts for it', () => {
        vi.stubEnv('GH_HOST', 'github.internal');
        expect(githubApiOfflineRefusal(undefined, { ...ON, GH_HOST: 'github.internal' })).toBe('RIGOUR_OFFLINE=1: not contacting api.github.com; set GITHUB_API_URL to your GitHub Enterprise API');
        expect(githubApiOfflineRefusal('https://api.github.com', { ...ON, GH_HOST: 'github.internal' })).toBeTruthy();
        expect(githubApiOfflineRefusal('https://github.internal/api/v3', ON)).toBeUndefined();
        expect(githubApiOfflineRefusal(undefined, {})).toBeUndefined();
    });

    it('git fetch or push to origin: refused when origin is public GitHub', () => {
        expect(originOfflineRefusal(repoWith('https://github.com/acme/app'), ON)).toContain('not contacting github.com');
        expect(originOfflineRefusal(repoWith('git@github.internal:acme/app.git'), ON)).toBeUndefined();
    });

    it('does not start a gh call that would reach public GitHub: its caller reads the reason, at once', async () => {
        vi.stubEnv('RIGOUR_OFFLINE', '1');
        vi.stubEnv('GH_HOST', '');
        const started = Date.now();
        const run = await defaultExec('gh', ['api', 'repos/{owner}/{repo}/pulls'], { cwd: repoWith('git@github.com:acme/app.git'), timeoutMs: 60_000 });
        expect(run).toEqual({ exitCode: 1, stdout: '', stderr: expect.stringContaining('RIGOUR_OFFLINE=1: not contacting github.com') });
        // Not started, so no network wait: a bound no busy runner reaches, far under gh's own timeout.
        expect(Date.now() - started).toBeLessThan(10_000);
    });

    it("doctor shows each path's real address and state", () => {
        const base = { reviewers: [], reviewerEnabled: false, registryCheck: { enabled: false }, telemetry: false };
        const line = (plan: ReturnType<typeof egressPlan>, start: string) => plan.lines.find(l => l.what.startsWith(start));
        const ghOnly = egressPlan({ ...base, cwd: repoWith('git@github.com:acme/app.git'), env: { ...ON, GH_HOST: 'github.internal' } });
        expect(line(ghOnly, 'gh (')).toMatchObject({ address: 'github.internal', state: 'on', source: 'GH_HOST' });
        expect(line(ghOnly, 'GitHub API')).toMatchObject({ address: 'api.github.com', state: 'refused' });
        const both = egressPlan({ ...base, cwd: repoWith('git@github.com:acme/app.git'), env: { ...ON, GH_HOST: 'github.internal', GITHUB_API_URL: 'https://api.github.com' } });
        expect(line(both, 'GitHub API')).toMatchObject({ address: 'https://api.github.com', state: 'refused' });
        // gh api (the reviewer's reads) does not follow origin: without GH_HOST the line says github.com, refused.
        const fromOrigin = egressPlan({ ...base, cwd: repoWith('https://github.internal/acme/app'), env: ON });
        expect(line(fromOrigin, 'gh (')).toMatchObject({ address: 'github.com', state: 'refused', source: "gh's default for gh api (GH_HOST unset)" });
    });
});
