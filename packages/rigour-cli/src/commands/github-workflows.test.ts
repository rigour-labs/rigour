import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import yaml from 'yaml';
import { githubWorkflows, type GeneratedWorkflow, type WorkflowKind } from './github-workflows.js';

const parse = (w: GeneratedWorkflow) => yaml.parse(w.content);
const of = (all: GeneratedWorkflow[], kind: WorkflowKind) => all.find(w => w.kind === kind)!;
const steps = (doc: any) => Object.values<any>(doc.jobs).flatMap(job => job.steps);
const runText = (doc: any) => steps(doc).map(s => s.run ?? '').join('\n');
const step = (doc: any, name: string) => steps(doc).findIndex(s => String(s.name).startsWith(name));
const RIGOUR_DIR = '${{ runner.temp }}/rigour';
const CLI = `"${RIGOUR_DIR}/node" "${RIGOUR_DIR}/lib/node_modules/@rigour-labs/cli/dist/bin.js"`;

describe('githubWorkflows', () => {
    const plain = githubWorkflows({ version: '7.1.0' });
    const enforcing = githubWorkflows({ version: '7.1.0', enforce: true, checkRun: true, install: 'npm', defaultBranch: 'main' });

    it('writes three workflows that parse as YAML, at their paths, each marked on its first line', () => {
        for (const set of [plain, enforcing]) {
            expect(set.map(w => w.path)).toEqual(['.github/workflows/rigour-review.yml', '.github/workflows/rigour-learn.yml', '.github/workflows/rigour-outcomes.yml']);
            for (const w of set) {
                expect(w.content.split('\n')[0]).toBe(`# rigour:workflow ${w.kind}`);
                expect(() => parse(w)).not.toThrow();
                expect(parse(w).name).toMatch(/^Rigour /);
            }
        }
    });

    it('never uses pull_request_target, and pins the CLI to one exact version installed globally', () => {
        for (const w of [...plain, ...enforcing]) {
            const doc = parse(w);
            expect(Object.keys(doc.on)).not.toContain('pull_request_target');
            expect(w.content).not.toMatch(/pull_request_target:|npx|@latest/);
            expect(Object.values<any>(doc.jobs)[0].env.RIGOUR_VERSION).toBe('7.1.0');
            expect(runText(doc)).toContain('npm install --global --prefix "${{ runner.temp }}/rigour" "@rigour-labs/cli@${RIGOUR_VERSION}"');
            const checkout = steps(doc).find(s => String(s.uses).startsWith('actions/checkout@'));
            expect(checkout.with).toMatchObject({ 'fetch-depth': 0, 'persist-credentials': false });
        }
        expect(() => githubWorkflows({ version: 'latest' })).toThrow(/not an exact version/);
        expect(() => githubWorkflows({ version: '7.1.0\n  evil: true' })).toThrow(/not an exact version/);
    });

    it('gives each workflow only the permissions it needs, and a concurrency group', () => {
        expect(parse(of(plain, 'review')).permissions).toEqual({ contents: 'read', 'pull-requests': 'write' });
        expect(parse(of(enforcing, 'review')).permissions).toEqual({ contents: 'read', 'pull-requests': 'write', checks: 'write' });
        for (const kind of ['learn', 'outcomes'] as const) {
            expect(parse(of(plain, kind)).permissions).toEqual({ contents: 'read', 'pull-requests': 'read', checks: 'read' });
        }
        for (const w of plain) expect(parse(w).concurrency.group).toMatch(/^rigour-/);
        expect(parse(of(plain, 'review')).concurrency['cancel-in-progress']).toBe(true);
    });

    it('reviews independently and enforces only when asked, and posts a check run only when asked', () => {
        const review = runText(parse(of(plain, 'review')));
        expect(review).toContain('args=(review --base "origin/${BASE_REF}" --json)');
        expect(review).not.toContain('--independent');
        expect(review).not.toContain('--as check-run');
        expect(steps(parse(of(plain, 'review'))).map(s => s.name)).not.toContain('Enforce the verdict # after posting, so the pull request shows why');
        const strict = parse(of(enforcing, 'review'));
        expect(runText(strict)).toContain('--json --independent)');
        expect(runText(strict)).toContain('--as check-run --blocking');
        expect(runText(strict)).toContain('[ "$status" = "PASS" ]');
        expect(steps(strict).map(s => s.run)).toContain('npm ci --ignore-scripts');
    });

    it('learns on a push to the default branch from the pull requests it merged, and syncs only when the team database is set', () => {
        const learn = parse(of(enforcing, 'learn'));
        expect(learn.on).toEqual({ push: { branches: ['main'] } });
        expect(parse(of(plain, 'learn')).on).toEqual({ push: null }); // default branch unknown: the job's if still holds
        expect(learn.jobs.learn.if).toBe('github.ref_name == github.event.repository.default_branch');
        expect(steps(learn)[0].with.ref).toBeUndefined();
        expect(runText(learn)).toContain('gh api "repos/${GITHUB_REPOSITORY}/commits/${GITHUB_SHA}/pulls"');
        expect(runText(learn)).toContain(`${CLI} learn-reviews --pr "$pr"`);
        expect(runText(learn)).toContain(`${CLI} outcomes --pr "$pr" --outcomes`);
        const sync = steps(learn).find(s => s.name === 'Sync with the team database');
        expect(sync.if).toBeUndefined();
        expect(Object.keys(sync.env)).toEqual(['RIGOUR_TEAM_DATABASE_URL', 'RIGOUR_TEAM_DATABASE_URL_COMMAND', 'RIGOUR_ORGANIZATION_ID', 'RIGOUR_TEAM_ID', 'RIGOUR_ACTOR_ID', 'RIGOUR_TEAM_REPOSITORIES']);
        expect(sync.run).toContain(`${CLI} team sync`);
        expect(sync.run).toMatch(/if \[ -z .*\]; then\n.*::notice::/);
    });

    it('shares its cache only on the default branch, where no pull request can write it, and keeps no dead artifact', () => {
        for (const w of [...plain, ...enforcing]) expect(w.content).not.toMatch(/upload-artifact/);
        for (const kind of ['learn', 'outcomes'] as const) {
            const doc = parse(of(enforcing, kind));
            expect(Object.keys(doc.on)).not.toContain('pull_request');
            expect(Object.values<any>(doc.jobs)[0].if).toBe('github.ref_name == github.event.repository.default_branch');
            const restore = steps(doc).find(s => String(s.uses).startsWith('actions/cache/restore@'));
            expect(restore.with['restore-keys']).toBe('rigour-learning-');
            expect(steps(doc).some(s => String(s.uses).startsWith('actions/cache/save@'))).toBe(true);
        }
        expect(of(enforcing, 'review').content).not.toMatch(/actions\/cache/);
    });

    it('sweeps nightly on a schedule and keeps what it learned for the learn workflow', () => {
        const nightly = parse(of(plain, 'outcomes'));
        expect(nightly.on.schedule[0].cron).toMatch(/^\d+ \d+ \* \* \*$/);
        expect(runText(nightly)).toContain(`${CLI} outcomes --last 50 --outcomes`);
    });

    it('installs Rigour before the project, outside the checkout, and runs it and node by absolute path', () => {
        for (const set of [plain, enforcing]) {
            for (const w of set) {
                const doc = parse(w);
                const install = steps(doc)[step(doc, 'Install Rigour')];
                expect(install['working-directory']).toBe('${{ runner.temp }}');
                expect(install.run).toContain(`cp "$(command -v node)" "${RIGOUR_DIR}/node"`);
                for (const s of steps(doc).slice(step(doc, 'Install Rigour') + 1)) {
                    // No bare `rigour` or `node` a pull request could put first on PATH.
                    expect(String(s.run ?? '')).not.toMatch(/(^\s*|\$\(|[;|&]\s*)(rigour|node) /m);
                }
            }
        }
        const review = parse(of(enforcing, 'review'));
        expect(step(review, 'Install Rigour')).toBeLessThan(step(review, 'Install project dependencies'));
        expect(runText(review)).toContain(`${CLI} "\${args[@]}"`);
        expect(runText(review)).toContain(`${CLI} review-post`);
        expect(runText(review)).toMatch(new RegExp(`status=\\$\\("${RIGOUR_DIR.replace(/[$.{}]/g, '\\$&')}/node" -e`));
    });

    it('installs the project with its scripts off, each package manager its own way, unless the team opts in', () => {
        const run = (install: any, installScripts = false) => {
            const doc = parse(of(githubWorkflows({ version: '7.1.0', enforce: true, install, installScripts }), 'review'));
            return steps(doc)[step(doc, 'Install project dependencies')];
        };
        expect(run('npm').run).toBe('npm ci --ignore-scripts');
        expect(run('pnpm').run).toBe('corepack enable && pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile');
        expect(run('yarn').run).toBe('corepack enable && yarn install --frozen-lockfile --ignore-scripts');
        expect(run('yarn-berry')).toMatchObject({ run: 'corepack enable && yarn install --immutable --mode=skip-build', env: { YARN_ENABLE_SCRIPTS: 'false', YARN_IGNORE_PATH: '1' } });
        expect(run('npm', true).run).toBe('npm ci');
        const optedIn = of(githubWorkflows({ version: '7.1.0', enforce: true, install: 'npm', installScripts: true }), 'review').content;
        expect(optedIn).toMatch(/^# WARNING: .*scripts/m);
        expect(of(enforcing, 'review').content).not.toMatch(/WARNING/);
    });

    it('gives RIGOUR_API_KEY to the review step only, never the installs or the job', () => {
        for (const w of [...plain, ...enforcing]) {
            const doc = parse(w);
            expect(JSON.stringify(Object.values<any>(doc.jobs)[0].env ?? {})).not.toContain('RIGOUR_API_KEY');
            const holders = steps(doc).filter(s => JSON.stringify(s.env ?? {}).includes('secrets.RIGOUR_API_KEY')).map(s => s.name);
            expect(holders).toEqual(w.kind === 'review' ? ['Review the change'] : []);
        }
    });

    it('says in its header how the binary that judges is kept from the pull request', () => {
        const head = of(enforcing, 'review').content.split('\n').filter(l => l.startsWith('#')).join('\n');
        expect(head).toContain('Rigour is installed first, outside the checkout, and run by absolute path with the node it was installed with');
        expect(head).toContain("The project's dependencies install with their scripts off");
        expect(head).toContain('RIGOUR_API_KEY reaches the review step only');
    });

    it('pins every action to a full commit SHA, with the version it is', () => {
        for (const w of [...plain, ...enforcing]) {
            const uses = w.content.split('\n').filter(l => /\buses:/.test(l));
            expect(uses.length).toBeGreaterThan(0);
            for (const line of uses) expect(line).toMatch(/uses: actions\/[a-z/-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
        }
    });

    it('passes actionlint when it is installed', () => {
        const probe = spawnSync('actionlint', ['-version'], { encoding: 'utf8' });
        if (probe.status !== 0) return; // not installed here: the YAML checks above still ran
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actionlint-'));
        try {
            const files = [...plain, ...enforcing.map(w => ({ ...w, path: w.path.replace('.yml', '-enforcing.yml') }))].map(w => {
                fs.mkdirSync(path.dirname(path.join(dir, w.path)), { recursive: true });
                fs.writeFileSync(path.join(dir, w.path), w.content);
                return w.path;
            });
            const lint = spawnSync('actionlint', ['-no-color', ...files], { cwd: dir, encoding: 'utf8' });
            expect(lint.stdout + lint.stderr).toBe('');
            expect(lint.status).toBe(0);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
