/**
 * The team's lessons on GitHub, and the full reviewer there (github-workflows.ts): what each job may touch, and the
 * generated steps run in a real bash against a GitHub that answers from files.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import yaml from 'yaml';
import { githubWorkflows, type WorkflowKind, type WorkflowOptions } from './github-workflows.js';

const doc = (kind: WorkflowKind, options: Partial<WorkflowOptions> = {}) => yaml.parse(githubWorkflows({ version: '7.1.0', defaultBranch: 'main', ...options }).find(w => w.kind === kind)!.content);
const stepOf = (job: any, name: string) => job.steps.find((s: any) => String(s.name).startsWith(name));

let temp: string;
beforeEach(() => { temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-actions-')); });
afterEach(() => { fs.rmSync(temp, { recursive: true, force: true }); });

/** A program first on PATH, for a step to call. */
function program(file: string, body: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
}

/** One generated step as the runner runs it: its expressions filled in, its own env, `bin` first on PATH. */
function run(step: any, env: Record<string, string> = {}) {
    const script = String(step.run).replaceAll('${{ runner.temp }}', temp);
    return spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
        encoding: 'utf8', cwd: temp, env: { PATH: `${path.join(temp, 'bin')}:${process.env.PATH}`, HOME: temp, RUNNER_TEMP: temp, GITHUB_REPOSITORY: 'acme/app', BASE_REF: 'main', DEFAULT_BRANCH: 'main', ...env },
    });
}

/** Rigour's own CLI, standing in: writes down its arguments and what it would read the lessons from. */
function fakeRigour(answer = '{"status":"PASS"}'): () => string {
    const log = path.join(temp, 'cli.log');
    program(path.join(temp, 'rigour', 'node'), `if [ "$1" = -e ]; then exec "${process.execPath}" "$@"; fi\nshift; echo "$* lessons=$RIGOUR_REVIEW_LESSONS" >> "${log}"\necho '${answer}'`);
    return () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');
}

const posix = process.platform !== 'win32' && spawnSync('jq', ['--version']).status === 0;

describe('the team\'s lessons on GitHub', () => {
    it('are left by both learning workflows after the database sync, and the database never reaches the review', () => {
        for (const kind of ['learn', 'outcomes'] as const) {
            const job = Object.values<any>(doc(kind).jobs)[0];
            const names = job.steps.map((s: any) => String(s.name));
            expect(names.indexOf('Write the lessons for pull request reviews')).toBeGreaterThan(names.indexOf('Sync with the team database'));
            expect(stepOf(job, 'Share them').with.name).toBe('rigour-lessons');
        }
        for (const options of [{}, { enforce: true }, { reviewer: { judge: 'claude' as const } }]) {
            expect(JSON.stringify(doc('review', options))).not.toMatch(/TEAM_DATABASE|rigour-learning-/);
        }
    });

    it('are fetched before the project installs, whose programs could change them', () => {
        const names = doc('review', { install: 'npm' }).jobs.review.steps.map((s: any) => String(s.name));
        expect(names.indexOf("Get the team's lessons")).toBeLessThan(names.findIndex((n: string) => n.startsWith('Install project dependencies')));
    });

    it.runIf(posix)('leave the team database\'s decisions out unless GitHub says the repository is private', () => {
        const step = stepOf(doc('learn').jobs.learn, 'Write the lessons');
        for (const [answer, own] of [['true', false], ['false', true], ['', true]] as const) {
            const calls = fakeRigour();
            program(path.join(temp, 'bin', 'gh'), answer ? `echo ${answer}` : 'exit 1');
            expect(run(step).status, answer).toBe(0);
            expect(calls().trim().split('\n').at(-1)!.includes('--own'), answer).toBe(own);
        }
    });

    /** GitHub with these artifacts and runs; a download writes the run's id as the lessons. */
    function github(artifacts: any[], events: Record<string, string>): void {
        fs.writeFileSync(path.join(temp, 'artifacts.json'), JSON.stringify({ artifacts }));
        fs.writeFileSync(path.join(temp, 'events.json'), JSON.stringify(events));
        program(path.join(temp, 'bin', 'gh'), [
            `if [ "$1 $2" = "run download" ]; then while [ "$1" != --dir ]; do [ "$1" = download ] && id=$2; shift; done; mkdir -p "$2"; echo "$id" > "$2/review-lessons.json"; exit 0; fi`,
            `case "$2" in */artifacts*) jq -r "$4" "${temp}/artifacts.json" ;; */runs/*) jq -r --arg id "\${2##*/}" '.[$id]' "${temp}/events.json" ;; esac`,
        ].join('\n'));
    }
    const artifact = (id: number, over: any = {}, run: any = {}) => ({ created_at: `2026-12-${10 + id}T00:00:00Z`, expired: false, ...over, workflow_run: { id, head_branch: 'main', repository_id: 1, head_repository_id: 1, ...run } });
    const fetched = () => {
        const file = path.join(temp, 'rigour-lessons', 'review-lessons.json');
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : undefined;
    };

    it.runIf(posix)('come from the newest run on this repository\'s default branch, never one a pull request started', () => {
        const step = stepOf(doc('review').jobs.review, "Get the team's lessons");
        // A branch of the pull request's, a fork's branch named main, and an expired one, all newer than the real one.
        const others = [artifact(4, {}, { head_branch: 'feature' }), artifact(5, {}, { head_repository_id: 2 }), artifact(6, { expired: true })];
        github([artifact(1), artifact(2), ...others], { 1: 'push', 2: 'schedule' });
        expect(run(step)).toMatchObject({ status: 0, stdout: expect.stringContaining('from run 2 on main') });
        expect(fetched()).toBe('2');
        // Same branch name, but a pull request event: not taken, and what an earlier step left there is gone.
        github([artifact(3)], { 3: 'pull_request' });
        expect(run(step)).toMatchObject({ status: 0, stdout: expect.stringContaining('::notice::No team lessons found') });
        expect(fetched()).toBeUndefined();
        github(others, {});
        expect(run(step).status).toBe(0);
        expect(fetched()).toBeUndefined();
        program(path.join(temp, 'bin', 'gh'), 'echo "HTTP 403" >&2; exit 1');
        expect(run(step)).toMatchObject({ status: 0, stdout: expect.stringContaining('::notice::No team lessons found') });
    });

    it.runIf(posix)('are what the review reads when they were found, and only then', () => {
        const step = stepOf(doc('review').jobs.review, 'Review the change');
        const calls = fakeRigour();
        expect(run(step).status).toBe(0);
        expect(calls()).toMatch(/lessons=$/m);
        const file = path.join(temp, 'rigour-lessons', 'review-lessons.json');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, '{"lessons":[]}');
        expect(run(step).status).toBe(0);
        expect(calls()).toContain(`lessons=${file}`);
    });
});

describe('the full reviewer on GitHub', () => {
    const claude = { judge: 'claude' } as const;

    it('judges in a job that can only read, and posts from one that holds no model login', () => {
        const review = doc('review', { reviewer: claude, enforce: true, checkRun: true });
        expect(review.permissions).toEqual({});
        expect(review.jobs.judge.permissions).toEqual({ contents: 'read', actions: 'read', 'pull-requests': 'read' });
        expect(review.jobs.review.permissions).toEqual({ contents: 'read', 'pull-requests': 'write', checks: 'write' });
        const holders = (job: any) => job.steps.filter((s: any) => /secrets\./.test(JSON.stringify(s))).map((s: any) => s.name);
        expect(holders(review.jobs.judge)).toEqual(['Review the change']);
        expect(holders(review.jobs.review)).toEqual([]);
    });

    it('keeps the job a branch rule requires running when the judge\'s job failed: GitHub passes a skipped check', () => {
        const review = doc('review', { reviewer: claude, enforce: true });
        expect(review.jobs.review).toMatchObject({ needs: 'judge', if: '${{ !cancelled() }}' });
        const names = review.jobs.review.steps.map((s: any) => String(s.name));
        expect(names.findIndex((n: string) => n === 'Get the report')).toBeLessThan(names.findIndex((n: string) => n.startsWith('Post the review')));
        expect(names.at(-1)).toMatch(/^Enforce the verdict/);
    });

    it.runIf(posix)('runs the reviewer with whichever login is set, and without one runs the other checks and says so', () => {
        const step = stepOf(doc('review', { reviewer: claude }).jobs.judge, 'Review the change');
        const calls = fakeRigour();
        const last = () => calls().trim().split('\n').at(-1)!;
        expect(run(step, { CLAUDE_CODE_OAUTH_TOKEN: 'synthetic', ANTHROPIC_API_KEY: '' }).status).toBe(0);
        expect(last()).toMatch(/^review --base origin\/main --json --reviewer /);
        expect(run(step, { CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: 'synthetic' }).status).toBe(0);
        expect(last()).toContain('--reviewer');
        const none = run(step, { CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '' });
        expect(none.stdout).toContain('::notice::No CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY secret in this run');
        expect(last()).not.toContain('--reviewer');
        expect(last()).not.toContain('--deep');
    });

    it('takes the api judge\'s key from the secret its key_env names, and installs no agent CLI for it', () => {
        const judge = doc('review', { reviewer: { judge: 'api', keyEnv: 'OPENROUTER_API_KEY' } }).jobs.judge;
        expect(stepOf(judge, 'Review the change').env.OPENROUTER_API_KEY).toBe('${{ secrets.OPENROUTER_API_KEY }}');
        expect(JSON.stringify(judge)).not.toMatch(/claude-code|ANTHROPIC/);
        expect(() => doc('review', { reviewer: { judge: 'api', keyEnv: 'key }}' } })).toThrow(/a GitHub secret's name/);
    });

    it('builds on the last push\'s verdict when it only advises, and reads each push whole when it enforces', () => {
        const advisory = doc('review', { reviewer: claude, install: 'npm' }).jobs.judge.steps;
        const names = advisory.map((s: any) => String(s.name ?? s.uses));
        expect(advisory[0].with.ref).toBe('${{ github.event.pull_request.head.sha }}');
        const [restore, build, review, keep, save] = ['Get what the last push', 'Build on it', 'Review the change', 'Keep what this review', 'Save it'].map(n => names.findIndex((name: string) => name.startsWith(n)));
        expect([restore, build, review, keep, save]).toEqual([restore, build, review, keep, save].sort((a, b) => a - b));
        expect(restore).toBeGreaterThan(0);
        // By pull request, and never where Rigour is installed: a later run would execute what this one saved.
        for (const step of [advisory[restore], advisory[save]]) expect(step.with).toMatchObject({ path: '${{ runner.temp }}/rigour-state', key: 'rigour-review-state-${{ github.event.pull_request.number }}-${{ github.event.pull_request.head.sha }}-${{ github.run_attempt }}' });
        const enforcing = doc('review', { reviewer: claude, enforce: true }).jobs.judge;
        expect(JSON.stringify(enforcing)).not.toMatch(/actions\/cache|review-import|head\.sha/);
        // No reviewer, no verdict to keep: as before.
        expect(JSON.stringify(doc('review'))).not.toMatch(/actions\/cache|review-import|head\.sha/);
    });

    it('installs Claude Code outside the checkout with no script run, at one exact version', () => {
        const install = stepOf(doc('review', { reviewer: claude }).jobs.judge, 'Install Claude Code');
        expect(install.run).toMatch(/--ignore-scripts .*"@anthropic-ai\/claude-code@\d+\.\d+\.\d+"/);
        expect(install.run).toContain('npm audit signatures');
        expect(install['working-directory']).toBe('${{ runner.temp }}');
    });
});

describe('the job that closes fixed comment threads', () => {
    it('is there only when asked for, and holds the only token that can push', () => {
        for (const options of [{}, { enforce: true }, { reviewer: { judge: 'claude' as const } }]) {
            expect(doc('review', options).jobs['close-threads']).toBeUndefined();
            const { 'close-threads': job, ...others } = doc('review', { ...options, closeThreads: true }).jobs;
            expect(job.permissions).toEqual({ contents: 'write', 'pull-requests': 'write' });
            expect(JSON.stringify([others, doc('review', options).permissions])).not.toContain('"contents":"write"');
        }
    });

    it('takes nothing from the pull request: no checkout, no artifact, no secret', () => {
        const job = doc('review', { closeThreads: true }).jobs['close-threads'];
        expect(job.steps.map((s: any) => s.uses ?? s.name).map((s: string) => s.replace(/@.*/, ''))).toEqual(['actions/setup-node', 'Install Rigour', 'Close what is fixed']);
        expect(JSON.stringify(job)).not.toMatch(/checkout|artifact|secrets\.|github\.head_ref|pull_request\.(?:title|body)/);
        expect(job.if).toContain('github.event.pull_request.head.repo.full_name == github.repository');
        expect(stepOf(job, 'Close what is fixed').run).toContain('review-post --close-threads');
    });

    it('cannot go with annotations, which have no threads', () => {
        expect(() => doc('review', { closeThreads: true, checkRun: true })).toThrow('nothing to close');
    });
});

describe('a review someone asks for in a comment', () => {
    const request = () => doc('request', { onRequest: true });
    const step = () => stepOf(request().jobs.request, 'Run the review again');
    /** GitHub, for one person's permission, one pull request and the runs on its commit. Every write is written down. */
    function github({ permission = 'write', state = 'open', runs = [] as any[] } = {}): () => string[] {
        const log = path.join(temp, 'writes.log');
        fs.rmSync(log, { force: true });
        fs.writeFileSync(path.join(temp, 'permission.json'), JSON.stringify({ permission }));
        fs.writeFileSync(path.join(temp, 'pull.json'), JSON.stringify({ state, head: { sha: 'abc123' } }));
        fs.writeFileSync(path.join(temp, 'runs.json'), JSON.stringify({ workflow_runs: runs }));
        program(path.join(temp, 'bin', 'gh'), [
            'args="$*"; case "$args" in *"-X POST"*) echo "$args" >> "' + log + '"; exit 0 ;; esac',
            'case "$2" in */collaborators/dev-a/permission) f=permission ;; */pulls/7) f=pull ;; */workflows/rigour-review.yml/runs*head_sha=abc123*) f=runs ;; *) exit 1 ;; esac',
            `jq -r "$4" "${temp}/$f.json"`,
        ].join('\n'));
        return () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
    }
    const ask = () => run(step(), { PR: '7', COMMENT: '55', ASKED_BY: 'dev-a' });
    const review = (id: number, over: any = {}) => ({ id, status: 'completed', pull_requests: [{ number: 7 }], ...over });
    const seen = 'api --silent -X POST repos/acme/app/issues/comments/55/reactions -f content=eyes';

    it('is a workflow of its own, only when asked for, that reads nothing of the pull request and holds no secret', () => {
        expect(githubWorkflows({ version: '7.1.0', defaultBranch: 'main' }).map(w => w.kind)).toEqual(['review', 'learn', 'outcomes']);
        const { on, permissions, jobs } = request();
        expect(on).toEqual({ issue_comment: { types: ['created'] } });
        expect(permissions).toEqual({ actions: 'write', 'pull-requests': 'write' });
        expect(jobs.request.steps).toHaveLength(1);
        expect(JSON.stringify(jobs)).not.toMatch(/checkout|secrets\.|npm /);
        expect(step().run).not.toContain('${{'); // nothing of the event is written into the script
        expect(JSON.stringify(step().env)).not.toContain('comment.body');
    });

    it.runIf(posix)('runs the last review of this commit again, for someone who may write', () => {
        const writes = github({ runs: [review(3, { pull_requests: [{ number: 9 }] }), review(2), review(1)] });
        expect(ask()).toMatchObject({ status: 0, stdout: expect.stringContaining('Reviewing abc123 again (run 2)') });
        expect(writes()).toEqual(['api --silent -X POST repos/acme/app/actions/runs/2/rerun', seen]);
        const fork = github({ permission: 'admin', runs: [review(4, { pull_requests: [] })] }); // GitHub names none on a fork's
        expect(ask().status).toBe(0);
        expect(fork()[0]).toContain('/runs/4/rerun');
    });

    it.runIf(posix)('does nothing for anyone else, on a closed pull request, or beside a review still running', () => {
        for (const permission of ['read', 'none', '']) {
            const writes = github({ permission, runs: [review(1)] });
            expect(ask()).toMatchObject({ status: 0, stdout: expect.stringContaining('::notice::Only someone who may write') });
            expect(writes()).toEqual([]);
        }
        const closed = github({ state: 'closed', runs: [review(1)] });
        expect(ask().stdout).toContain('is closed');
        expect(closed()).toEqual([]);
        const running = github({ runs: [review(1, { status: 'in_progress' })] });
        expect(ask().stdout).toContain('already running');
        expect(running()).toEqual([seen]);
    });

    it.runIf(posix)('says so when no review ever ran on the commit', () => {
        const writes = github();
        expect(ask()).toMatchObject({ status: 1, stdout: expect.stringContaining('::warning::No review has run on abc123') });
        expect(writes()).toEqual([seen.replace('eyes', 'confused')]);
    });

    it.runIf(posix)('is a fresh look: a run started again reads the whole change, and saves its own verdict', () => {
        const judge = doc('review', { reviewer: { judge: 'claude' } }).jobs.judge;
        const calls = fakeRigour();
        program(path.join(temp, 'bin', 'git'), 'exit 0');
        expect(run(stepOf(judge, 'Build on it'), { GITHUB_RUN_ATTEMPT: '1' }).status).toBe(0);
        expect(calls()).toContain('review-import --if-present');
        const again = run(stepOf(judge, 'Build on it'), { GITHUB_RUN_ATTEMPT: '2' });
        expect(again).toMatchObject({ status: 0, stdout: expect.stringContaining('reads the whole change') });
        expect(calls().match(/review-import/g)).toHaveLength(1);
        expect(stepOf(judge, 'Save it').with.key).toMatch(/-\$\{\{ github\.run_attempt \}\}$/);
    });
});
