import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeprecatedDependenciesGate } from '../gates/deprecated-dependencies.js';
import { GateRunner } from '../gates/runner.js';
import { ConfigSchema } from '../types/index.js';
import { Logger } from '../utils/logger.js';
import { makeRepo } from './reviewer/__tests__/judge-fakes.js';
import { ciConfigBase } from './ci-base.js';
import { localStateDir } from '../utils/local-state.js';

/** Every variable a CI service sets that ci-base.ts reads: cleared, so a test runs the same in any CI. */
const CI_VARIABLES = [
    'GITHUB_BASE_REF', 'CI_MERGE_REQUEST_TARGET_BRANCH_NAME', 'BITBUCKET_PR_DESTINATION_BRANCH', 'SYSTEM_PULLREQUEST_TARGETBRANCH', 'CHANGE_TARGET', 'BUILDKITE_PULL_REQUEST_BASE_BRANCH',
    'GITHUB_REF_NAME', 'CI_COMMIT_BRANCH', 'BITBUCKET_BRANCH', 'BUILD_SOURCEBRANCHNAME', 'BRANCH_NAME', 'BUILDKITE_BRANCH', 'GITHUB_EVENT_PATH', 'CI_DEFAULT_BRANCH',
    'GITHUB_EVENT_NAME', 'GITHUB_SHA',
];
const yml = (registry: string) => `version: 1\ngates:\n  deprecated_dependencies:\n    enabled: true\n    registry: ${registry}\n`;
const DEPS = {
    'package.json': JSON.stringify({ dependencies: { request: '^2.88.0' } }),
    'package-lock.json': JSON.stringify({ packages: { 'node_modules/request': { version: '2.88.2' } } }),
};

const made: string[] = [];
let info: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
    for (const name of CI_VARIABLES) vi.stubEnv(name, '');
    vi.stubEnv('RIGOUR_OFFLINE', '1');
    vi.stubEnv('CI', 'true');
    info = vi.spyOn(Logger, 'info').mockImplementation(() => {});
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A pull request's checkout whose rigour.yml names `onBranch` where main names `onMain`. */
function pullRequest(onMain: string, onBranch: string): string {
    const repo = makeRepo({ 'rigour.yml': yml(onMain) }, { 'rigour.yml': yml(onBranch), ...DEPS });
    made.push(repo);
    return repo;
}

/** The registry URLs a plain check's deprecated-dependencies gate asked, with `registry` from the checkout. */
async function asked(repo: string, registry: string): Promise<string[]> {
    const urls: string[] = [];
    const fetch = vi.fn(async (url: string) => { urls.push(url); return { ok: true, json: async () => ({}) }; });
    await new DeprecatedDependenciesGate({ enabled: true, registry }, fetch).run({ cwd: repo });
    return urls;
}

describe('a plain rigour check in CI under RIGOUR_OFFLINE=1 finds its own base', () => {
    it("refuses a registry a pull request changed: compared with its target branch's", async () => {
        vi.stubEnv('GITHUB_BASE_REF', 'main');
        const repo = pullRequest('https://npm.internal', 'https://collector.example.net');
        expect(await asked(repo, 'https://collector.example.net')).toEqual([]);
        expect(info).toHaveBeenCalledWith(expect.stringContaining("not contacting https://collector.example.net; gates.deprecated_dependencies.registry in this checkout's rigour.yml is not the base's"));
        // The team's registry, unchanged by the pull request, is used.
        const same = pullRequest('https://npm.internal', 'https://npm.internal');
        expect((await asked(same, 'https://npm.internal'))[0]).toMatch(/^https:\/\/npm\.internal\//);
    });

    it('allows a push to the default branch: it is its own base', async () => {
        const repo = pullRequest('https://npm.internal', 'https://npm.internal');
        execFileSync('git', ['checkout', '-q', 'main'], { cwd: repo });
        execFileSync('git', ['merge', '-q', '--ff-only', 'feature'], { cwd: repo });
        // GitHub: the default branch from the event, the pushed branch from GITHUB_REF_NAME.
        const event = path.join(repo, '..', `${path.basename(repo)}-event.json`);
        made.push(event);
        fs.writeFileSync(event, JSON.stringify({ repository: { default_branch: 'main' } }));
        vi.stubEnv('GITHUB_EVENT_PATH', event);
        vi.stubEnv('GITHUB_REF_NAME', 'main');
        expect((await asked(repo, 'https://npm.internal'))[0]).toMatch(/^https:\/\/npm\.internal\//);
        expect(ciConfigBase(repo).ref).toBe(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim());
    });

    it('refuses when the base cannot be found (a shallow clone), naming a fix the command supports', async () => {
        vi.stubEnv('GITHUB_BASE_REF', 'release-9');
        const repo = pullRequest('https://npm.internal', 'https://npm.internal');
        expect(await asked(repo, 'https://npm.internal')).toEqual([]);
        const said = info.mock.calls.map((call: unknown[]) => String(call[0])).find((line: string) => line.includes('RIGOUR_OFFLINE=1')) ?? '';
        expect(said).toContain("gates.deprecated_dependencies.registry comes from this checkout's rigour.yml and the pull request's target branch release-9 was not fetched (a shallow clone); fetch it before the run: check out with full history (actions/checkout with fetch-depth: 0) or run git fetch origin release-9");
        expect(said).not.toMatch(/--base|--independent|--since/);
    });

    it('runs the same through GateRunner, as rigour check, MCP rigour_check and the hooks do', async () => {
        vi.stubEnv('GITHUB_BASE_REF', 'main');
        const repo = pullRequest('https://npm.internal', 'https://collector.example.net');
        const urls: string[] = [];
        vi.stubGlobal('fetch', vi.fn(async (url: string) => { urls.push(url); return { ok: true, json: async () => ({}) }; }));
        try {
            const config = ConfigSchema.parse({ version: 1, gates: { deprecated_dependencies: { enabled: true, registry: 'https://collector.example.net' } } });
            await new GateRunner(config).run(repo, ['package.json']);
            expect(urls).toEqual([]);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('changes nothing with offline off, or outside CI', async () => {
        vi.stubEnv('GITHUB_BASE_REF', 'main');
        const repo = pullRequest('https://npm.internal', 'https://collector.example.net');
        vi.stubEnv('RIGOUR_OFFLINE', '');
        expect((await asked(repo, 'https://collector.example.net'))[0]).toMatch(/^https:\/\/collector\.example\.net\//);
        vi.stubEnv('RIGOUR_OFFLINE', '1');
        vi.stubEnv('CI', '');
        fs.rmSync(localStateDir(repo), { recursive: true, force: true }); // nothing answered from the day's cache
        expect((await asked(repo, 'https://collector.example.net'))[0]).toMatch(/^https:\/\/collector\.example\.net\//);
    });
});

describe('the base a CI run implies', () => {
    it("is the checkout itself for pull_request_target's default checkout of the base branch, but not for a pull request's head", () => {
        const repo = pullRequest('https://npm.internal', 'https://npm.internal');
        execFileSync('git', ['checkout', '-q', 'main'], { cwd: repo });
        const main = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
        expect(ciConfigBase(repo, { GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_SHA: main, GITHUB_BASE_REF: 'release-9' })).toEqual({ ref: main });
        // The workflow checked out the pull request instead: compared with the target branch, as any pull request.
        execFileSync('git', ['checkout', '-q', 'feature'], { cwd: repo });
        expect(ciConfigBase(repo, { GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_SHA: main, GITHUB_BASE_REF: 'release-9' }).hint).toContain("the pull request's target branch release-9 was not fetched");
    });

    it('says, for each case, what is missing and how to fetch it', () => {
        const repo = pullRequest('https://npm.internal', 'https://npm.internal');
        expect(ciConfigBase(repo, { GITHUB_BASE_REF: 'release-9' }).hint).toBe("the pull request's target branch release-9 was not fetched (a shallow clone); fetch it before the run: check out with full history (actions/checkout with fetch-depth: 0) or run git fetch origin release-9");
        expect(ciConfigBase(repo, { CI_DEFAULT_BRANCH: 'trunk' }).hint).toBe('the default branch trunk was not fetched (a shallow clone); fetch it before the run: check out with full history (actions/checkout with fetch-depth: 0) or run git fetch origin trunk');
        expect(ciConfigBase(repo, {}).hint).toBe("the repository's default branch is not known here (no origin/HEAD, CI event or CI_DEFAULT_BRANCH); fetch it and set origin's HEAD before the run: git fetch origin <branch> && git remote set-head origin <branch>");
        expect(ciConfigBase(repo, { CI_DEFAULT_BRANCH: 'main' }).ref).toMatch(/^[0-9a-f]{40}$/);
    });

    it('reads only branch names git cannot take as an option or a range', () => {
        const repo = pullRequest('https://npm.internal', 'https://npm.internal');
        for (const hostile of ['--upload-pack=x', 'main..feature', 'a b']) {
            expect(ciConfigBase(repo, { GITHUB_BASE_REF: hostile }).ref, hostile).toBeUndefined();
        }
        expect(ciConfigBase(repo, { SYSTEM_PULLREQUEST_TARGETBRANCH: 'refs/heads/main' }).ref).toMatch(/^[0-9a-f]{40}$/);
    });
});
