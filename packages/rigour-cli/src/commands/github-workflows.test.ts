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

describe('githubWorkflows', () => {
    const plain = githubWorkflows({ version: '7.1.0' });
    const enforcing = githubWorkflows({ version: '7.1.0', enforce: true, checkRun: true, install: 'npm ci' });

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
            expect(runText(doc)).toContain('npm install -g "@rigour-labs/cli@${RIGOUR_VERSION}"');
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
        expect(steps(strict).map(s => s.run)).toContain('npm ci');
    });

    it('learns only from a merged pull request, from the base branch, and syncs only when the team database is set and the PR is not a fork', () => {
        const learn = parse(of(plain, 'learn'));
        expect(learn.on).toEqual({ pull_request: { types: ['closed'] } });
        expect(learn.jobs.learn.if).toBe('github.event.pull_request.merged == true');
        expect(steps(learn)[0].with.ref).toBe('${{ github.event.pull_request.base.ref }}');
        expect(runText(learn)).toContain('rigour learn-reviews --pr "$PR_NUMBER"');
        expect(runText(learn)).toContain('rigour outcomes --pr "$PR_NUMBER" --outcomes');
        const sync = steps(learn).find(s => s.name === 'Sync with the team database');
        expect(sync.if).toBe('github.event.pull_request.head.repo.full_name == github.repository');
        expect(Object.keys(sync.env)).toEqual(['RIGOUR_TEAM_DATABASE_URL', 'RIGOUR_TEAM_DATABASE_URL_COMMAND', 'RIGOUR_ORGANIZATION_ID', 'RIGOUR_TEAM_ID', 'RIGOUR_ACTOR_ID', 'RIGOUR_TEAM_REPOSITORIES']);
        expect(sync.run).toContain('rigour team sync');
        expect(sync.run).toMatch(/if \[ -z .*\]; then\n.*::notice::/);
    });

    it('sweeps nightly on a schedule and keeps what it learned for the learn workflow', () => {
        const nightly = parse(of(plain, 'outcomes'));
        expect(nightly.on.schedule[0].cron).toMatch(/^\d+ \d+ \* \* \*$/);
        expect(runText(nightly)).toContain('rigour outcomes --last 50 --outcomes');
        expect(steps(nightly).map(s => s.uses).filter(Boolean)).toEqual(expect.arrayContaining(['actions/cache/restore@v4', 'actions/cache/save@v4']));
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
