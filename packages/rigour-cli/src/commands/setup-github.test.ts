import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkRepoSetup } from './repo-setup.js';
import { setupGithubCommand, type Run } from './setup-github.js';

const PR_BRANCH = 'rigour/github-workflows';

let root: string;
let cwd: string;
let remote: string;
const savedAgentHome = process.env.RIGOUR_AGENT_HOME;
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
const now = new Date('2026-10-21T12:00:00Z');

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-github-'));
    process.env.RIGOUR_AGENT_HOME = path.join(root, '.agent-home');
    remote = path.join(root, 'remote.git');
    cwd = path.join(root, 'repo');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    execFileSync('git', ['init', '-q', '-b', 'main', cwd]);
    for (const [k, v] of [['user.email', 'dev-a@example.com'], ['user.name', 'dev-a']]) git(cwd, 'config', k, v);
    fs.writeFileSync(path.join(cwd, 'README.md'), 'acme\n');
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-q', '-m', 'init');
    git(cwd, 'remote', 'add', 'origin', remote);
    git(cwd, 'push', '-q', '-u', 'origin', 'main');
    git(cwd, 'remote', 'set-head', 'origin', '--auto');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
    if (savedAgentHome === undefined) delete process.env.RIGOUR_AGENT_HOME; else process.env.RIGOUR_AGENT_HOME = savedAgentHome;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** Real git; `gh` recorded and answered with a pull request URL. */
function runner(calls: string[][]): Run {
    return (cmd, args, dir) => {
        if (cmd === 'gh') {
            calls.push(args);
            return { code: 0, stdout: 'https://github.com/acme/app/pull/7\n', stderr: '' };
        }
        const r = spawnSync(cmd, args, { cwd: dir, encoding: 'utf8' });
        return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
    };
}

describe('rigour setup --github', () => {
    it('writes the three workflows, keeps one already there unless --force, and doctor sees all three', async () => {
        const ids = async () => (await checkRepoSetup(cwd, now, [])).filter(c => c.id.startsWith('pr')).map(c => [c.id, c.state]);
        expect(await ids()).toEqual([['pr', 'missing'], ['pr-learn', 'optional'], ['pr-outcomes', 'optional']]);
        fs.mkdirSync(path.join(cwd, '.github/workflows'), { recursive: true });
        fs.writeFileSync(path.join(cwd, '.github/workflows/rigour-review.yml'), '# the team edited this\n');
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0' })).toBe(0);
        expect(fs.readFileSync(path.join(cwd, '.github/workflows/rigour-review.yml'), 'utf8')).toBe('# the team edited this\n');
        expect(fs.readFileSync(path.join(cwd, '.github/workflows/rigour-learn.yml'), 'utf8')).toContain('rigour learn-reviews --pr');
        expect(await ids()).toEqual([['pr', 'missing'], ['pr-learn', 'set up'], ['pr-outcomes', 'set up']]);
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0', force: true })).toBe(0);
        expect(await ids()).toEqual([['pr', 'set up'], ['pr-learn', 'set up'], ['pr-outcomes', 'set up']]);
    });

    it('warns when review.trusted_bots names a login every workflow posts as', async () => {
        fs.writeFileSync(path.join(cwd, 'rigour.yml'), 'version: 1\nreview:\n  trusted_bots:\n    - login: github-actions[bot]\n');
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0' })).toBe(0);
        expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toContain('review.trusted_bots lists github-actions[bot]');
    });

    it('--reviewer writes the full reviewer for a judge rigour.yml lists, and says why it cannot otherwise', async () => {
        const review = () => fs.readFileSync(path.join(cwd, '.github/workflows/rigour-review.yml'), 'utf8');
        const setup = (reviewer: string) => setupGithubCommand(cwd, { rigourVersion: '7.1.0', force: true, reviewer });
        const said = () => vi.mocked(console.error).mock.calls.flat().join('\n');
        // The default judge is claude, with no rigour.yml at all.
        expect(await setup('claude')).toBe(0);
        expect(review()).toContain('secrets.CLAUDE_CODE_OAUTH_TOKEN');
        expect(await setup('api')).toBe(2);
        expect(said()).toContain('review.reviewer.reviewers in rigour.yml does not list api');
        fs.writeFileSync(path.join(cwd, 'rigour.yml'), 'version: 1\nreview:\n  reviewer:\n    reviewers: [api]\n    api: { url: "https://models.example.com/v1", model: m-1, key_env: MODEL_KEY }\n');
        expect(await setup('api')).toBe(0);
        expect(review()).toContain('MODEL_KEY: ${{ secrets.MODEL_KEY }}');
        expect(await setup('codex')).toBe(2);
        expect(said()).toContain('the judges a GitHub runner can sign in are claude and api');
    });

    it('refuses a version that is not exact', async () => {
        expect(await setupGithubCommand(cwd, { rigourVersion: 'latest' })).toBe(2);
        expect(fs.existsSync(path.join(cwd, '.github'))).toBe(false);
    });

    it('--open-pr commits them on a branch off the default branch, pushes it and opens a pull request, leaving the working tree alone', async () => {
        const calls: string[][] = [];
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0', openPr: true, checkRun: true }, runner(calls))).toBe(0);
        expect(fs.existsSync(path.join(cwd, '.github'))).toBe(false);
        expect(git(cwd, 'status', '--porcelain')).toBe('');
        expect(git(remote, 'ls-tree', '-r', '--name-only', PR_BRANCH).split('\n').sort()).toEqual(['.github/workflows/rigour-learn.yml', '.github/workflows/rigour-outcomes.yml', '.github/workflows/rigour-review.yml', 'README.md']);
        expect(git(remote, 'show', `${PR_BRANCH}:.github/workflows/rigour-review.yml`)).toContain('--as check-run');
        expect(git(remote, 'rev-parse', `${PR_BRANCH}~1`)).toBe(git(remote, 'rev-parse', 'main'));
        expect(calls).toHaveLength(1);
        expect(calls[0].slice(0, 5)).toEqual(['pr', 'create', '--base', 'main', '--head']);
        expect(git(cwd, 'worktree', 'list').split('\n')).toHaveLength(1); // the temporary worktree is gone
    });

    it('--open-pr under RIGOUR_OFFLINE=1 with origin on public GitHub fetches, pushes and asks nothing, and says why', async () => {
        vi.stubEnv('RIGOUR_OFFLINE', '1');
        vi.stubEnv('GH_HOST', '');
        try {
            git(cwd, 'remote', 'set-url', 'origin', 'https://github.com/acme/app.git');
            const calls: string[][] = [];
            const said = vi.spyOn(console, 'error');
            expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0', openPr: true }, runner(calls))).toBe(2);
            expect(calls).toEqual([]);
            expect(said.mock.calls.map(c => String(c[0])).join('\n')).toContain('Cannot open the pull request: RIGOUR_OFFLINE=1: not contacting github.com');
            expect(git(cwd, 'worktree', 'list').split('\n')).toHaveLength(1);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('--open-pr takes the install from the default branch, not the working tree', async () => {
        fs.writeFileSync(path.join(cwd, 'tsconfig.json'), '{}\n');
        fs.writeFileSync(path.join(cwd, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
        git(cwd, 'add', '.');
        git(cwd, 'commit', '-q', '-m', 'pnpm');
        git(cwd, 'push', '-q', 'origin', 'main');
        fs.writeFileSync(path.join(cwd, 'package-lock.json'), '{}\n'); // only here, not on main
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0', openPr: true }, runner([]))).toBe(0);
        const review = git(remote, 'show', `${PR_BRANCH}:.github/workflows/rigour-review.yml`);
        expect(review).toContain('pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile');
        expect(review).not.toContain('npm ci');
        expect(git(remote, 'show', `${PR_BRANCH}:.github/workflows/rigour-learn.yml`)).toContain("branches: ['main']");
    });

    it('names the default branch in the learn workflow, from gh when git does not know it, and assumes main, saying so, when neither does', async () => {
        const learn = () => fs.readFileSync(path.join(cwd, '.github/workflows/rigour-learn.yml'), 'utf8');
        git(cwd, 'remote', 'set-head', 'origin', '--delete');
        const gh = (answer: string | null): Run => (cmd, args, dir) => cmd === 'gh'
            ? (answer === null ? { code: 1, stdout: '', stderr: 'gh: not logged in' } : { code: 0, stdout: `${answer}\n`, stderr: '' })
            : runner([])(cmd, args, dir);
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0' }, gh('trunk'))).toBe(0);
        expect(learn()).toContain("branches: ['trunk']");
        expect(vi.mocked(console.error).mock.calls.flat().join('\n')).not.toMatch(/assumed/);
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0', force: true }, gh(null))).toBe(0);
        expect(learn()).toContain("branches: ['main']");
        expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toMatch(/Could not tell the default branch.*assumed main/);
        // --open-pr needs the real one: it branches off it.
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0', openPr: true }, gh(null))).toBe(2);
    });

    it('refuses a default branch it cannot write into the learn workflow, writing nothing', async () => {
        git(cwd, 'push', '-q', 'origin', 'main:rel+1');
        git(cwd, 'fetch', '-q', 'origin');
        git(cwd, 'remote', 'set-head', 'origin', 'rel+1');
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0' })).toBe(2);
        expect(fs.existsSync(path.join(cwd, '.github'))).toBe(false);
        expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toMatch(/"rel\+1" \(from origin\/HEAD\) is not a plain branch name/);
    });

    it('installs with scripts off by default; --install-scripts turns them on and says what that costs', async () => {
        fs.writeFileSync(path.join(cwd, 'tsconfig.json'), '{}\n');
        fs.writeFileSync(path.join(cwd, 'package.json'), '{"packageManager":"yarn@4.2.2"}\n');
        fs.writeFileSync(path.join(cwd, 'yarn.lock'), '__metadata:\n  version: 8\n');
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0' })).toBe(0);
        const file = path.join(cwd, '.github/workflows/rigour-review.yml');
        expect(fs.readFileSync(file, 'utf8')).toContain('yarn install --immutable --mode=skip-build');
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0', installScripts: true, force: true })).toBe(0);
        expect(fs.readFileSync(file, 'utf8')).toMatch(/^# WARNING: the project's install scripts run/m);
        expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toMatch(/install scripts run/);
    });

    it('enforcing, writes no install step, and refuses --install-scripts, saying why', async () => {
        fs.writeFileSync(path.join(cwd, 'tsconfig.json'), '{}\n');
        fs.writeFileSync(path.join(cwd, 'package-lock.json'), '{}\n');
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0', enforce: true })).toBe(0);
        const file = path.join(cwd, '.github/workflows/rigour-review.yml');
        expect(fs.readFileSync(file, 'utf8')).not.toContain('npm ci');
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0', enforce: true, installScripts: true, force: true })).toBe(2);
        expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toMatch(/--install-scripts cannot go with --enforce/);
        expect(vi.mocked(console.error).mock.calls.flat().join('\n')).not.toMatch(/--rigour-version/);
    });

    it('refuses a Yarn 2+ lockfile without packageManager (corepack would run Yarn 1), and warns for pnpm', async () => {
        fs.writeFileSync(path.join(cwd, 'tsconfig.json'), '{}\n');
        fs.writeFileSync(path.join(cwd, 'package.json'), '{"name":"app"}\n');
        fs.writeFileSync(path.join(cwd, 'yarn.lock'), '__metadata:\n  version: 8\n');
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0' })).toBe(2);
        expect(fs.existsSync(path.join(cwd, '.github'))).toBe(false);
        expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toMatch(/yarn.lock is Yarn 2 or later, but package.json names no "packageManager".*corepack would run Yarn 1/);
        fs.writeFileSync(path.join(cwd, 'package.json'), '{"packageManager":"yarn@1.22.22"}\n');
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0' })).toBe(2);
        // Enforcing installs nothing, so the lockfile needs no package manager to read it.
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0', enforce: true })).toBe(0);
        fs.rmSync(path.join(cwd, 'yarn.lock'));
        fs.rmSync(path.join(cwd, '.github'), { recursive: true });
        fs.writeFileSync(path.join(cwd, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
        vi.mocked(console.error).mockClear();
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0' })).toBe(0);
        expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toMatch(/pnpm-lock.yaml, but package.json names no "packageManager": "pnpm@…"/);
        expect(fs.readFileSync(path.join(cwd, '.github/workflows/rigour-review.yml'), 'utf8')).toContain('pnpm install --frozen-lockfile --ignore-scripts');
    });

    it('--open-pr says why it failed and removes the branch it made when the push is refused', async () => {
        git(cwd, 'checkout', '-q', '-b', PR_BRANCH);
        git(cwd, 'commit', '-q', '--allow-empty', '-m', 'someone else');
        git(cwd, 'push', '-q', 'origin', PR_BRANCH);
        git(cwd, 'checkout', '-q', 'main');
        git(cwd, 'branch', '-D', PR_BRANCH);
        const calls: string[][] = [];
        expect(await setupGithubCommand(cwd, { rigourVersion: '7.1.0', openPr: true }, runner(calls))).toBe(1);
        expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toMatch(/Could not open the pull request: git push/);
        expect(calls).toHaveLength(0);
        expect(git(cwd, 'branch', '--list', PR_BRANCH)).toBe('');
    });
});
