/** The GitLab jobs setup writes: what each may touch, and their scripts run in a real bash with stand-ins for npm and Rigour. */
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import yaml from 'yaml';
import { setupGitlabCommand, type SetupGitlabOptions } from './setup-gitlab.js';

const posix = process.platform !== 'win32';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-gitlab-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });

const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8');

/** Runs setup in `dir`: its exit code and what it said. */
function setup(options: SetupGitlabOptions = {}): { code: number; out: string } {
    const out: string[] = [];
    for (const stream of ['log', 'error'] as const) vi.spyOn(console, stream).mockImplementation(line => { out.push(String(line)); });
    return { code: setupGitlabCommand(dir, { rigourVersion: '7.6.1', ...options }), out: out.join('\n') };
}

/** The jobs setup writes. */
function jobs(options: SetupGitlabOptions = {}): any {
    expect(setup({ ...options, force: true }).code).toBe(0);
    return yaml.parse(read('.gitlab/rigour.yml'));
}

describe('the GitLab jobs', () => {
    it('run on merge requests, post after a review that failed, and give the token to the job that reads no code', () => {
        const { 'rigour-review': review, 'rigour-post': post } = jobs({ enforce: true, reviewer: 'claude' });
        for (const job of [review, post]) expect(job.rules[0].if).toBe('$CI_PIPELINE_SOURCE == "merge_request_event"');
        expect(post).toMatchObject({ needs: ['rigour-review'], environment: { name: 'rigour', action: 'access' }, variables: { GIT_STRATEGY: 'none' } });
        expect(post.rules[0].when).toBe('always');
        expect(review.environment).toBeUndefined();
        expect(review.artifacts).toMatchObject({ when: 'always', paths: ['rigour-review.json'] });
        expect(post.script[0]).not.toMatch(/ANTHROPIC_API_KEY|CLAUDE_CODE_OAUTH_TOKEN/);
    });

    it('pin one exact version', () => {
        expect(jobs()['rigour-review'].variables.RIGOUR_VERSION).toBe('7.6.1');
        expect(setup({ rigourVersion: 'latest' })).toMatchObject({ code: 2, out: expect.stringContaining('not an exact version') });
    });
});

describe.skipIf(!posix)('their scripts', () => {
    const REPORT = 'rigour-review.json';

    /** A program first on PATH. npm writes a CLI that logs its arguments and prints `answer`; git logs what it fetches. */
    function standIns(answer: string): void {
        const bin = path.join(dir, 'bin');
        fs.mkdirSync(bin);
        fs.mkdirSync(path.join(dir, 'checkout'));
        const program = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
        fs.writeFileSync(path.join(dir, 'cli.js'), `require('fs').appendFileSync(${JSON.stringify(path.join(dir, 'log'))}, 'rigour ' + process.argv.slice(2).join(' ') + ' token=' + (process.env.RIGOUR_GITLAB_TOKEN || '') + '\\n');\nconsole.log(${JSON.stringify(answer)});\n`);
        program('npm', `if [ "$1" = install ]; then
  echo "npm \${@: -1}" >> "${dir}/log"
  mkdir -p "$3/node_modules/@rigour-labs/cli/dist" "$3/node_modules/@anthropic-ai"
  cp "${dir}/cli.js" "$3/node_modules/@rigour-labs/cli/dist/bin.js"
fi`);
        program('git', `echo "git $*" >> "${dir}/log"`);
    }

    function run(job: any, env: Record<string, string> = {}) {
        return spawnSync('bash', ['--noprofile', '--norc', '-c', job.script[0]], {
            encoding: 'utf8', cwd: path.join(dir, 'checkout'),
            env: { PATH: `${path.join(dir, 'bin')}:${path.dirname(process.execPath)}:${process.env.PATH}`, HOME: dir, TMPDIR: dir, RIGOUR_VERSION: '7.6.1', CI_PROJECT_ID: '42', CI_MERGE_REQUEST_PROJECT_ID: '42', CI_MERGE_REQUEST_PROJECT_URL: 'https://gitlab.example.com/acme/app', CI_MERGE_REQUEST_TARGET_BRANCH_NAME: 'main', ...env },
        });
    }

    it('review against the target branch without the token, and keep the report', () => {
        standIns('{"status":"PASS","failures":[]}');
        const result = run(jobs()['rigour-review'], { RIGOUR_GITLAB_TOKEN: 'glpat' });
        expect(result.status, result.stderr).toBe(0);
        expect(read('log')).toContain('git fetch --quiet origin +refs/heads/main:refs/remotes/origin/main');
        expect(read('log')).toContain('npm @rigour-labs/cli@7.6.1\n');
        expect(read('log')).toContain('rigour review --base origin/main --json token=\n');
        expect(JSON.parse(read(`checkout/${REPORT}`)).status).toBe('PASS');
    });

    it("read the merge request's own head in a merged results pipeline, whose lines the comments use", () => {
        standIns('{"status":"PASS"}');
        run(jobs()['rigour-review']);
        expect(read('log')).not.toContain('git checkout');
        run(jobs()['rigour-review'], { CI_MERGE_REQUEST_SOURCE_BRANCH_SHA: 'abc123' });
        expect(read('log')).toMatch(/git checkout --quiet --detach abc123\ngit fetch /);
    });

    it("read the target branch from the merge request's project in a fork's pipeline", () => {
        standIns('{"status":"PASS"}');
        run(jobs()['rigour-review'], { CI_PROJECT_ID: '77' });
        expect(read('log')).toContain('git fetch --quiet https://gitlab.example.com/acme/app.git ');
    });

    it('print what was found, and fail the pipeline only when enforcing or without a verdict', () => {
        standIns('{"status":"FAIL","failures":[{"file":"src/a.ts","line":3,"message":"two requests"}],"reviewer":{"items":[{"file":"src/b.ts","line":9,"issue":"no lock"}]}}');
        const advising = run(jobs()['rigour-review']);
        expect(advising.status, advising.stderr).toBe(0);
        expect(advising.stdout).toContain('- src/a.ts:3 two requests\n- src/b.ts:9 no lock');
        const enforcing = run(jobs({ enforce: true })['rigour-review']);
        expect(enforcing.status).toBe(1);
        expect(read('log')).toContain('--json --independent');
        expect(fs.existsSync(path.join(dir, 'checkout', REPORT))).toBe(true); // rigour-post still has it
    });

    it('fail when the review could not start', () => {
        standIns('{"error":"no base"}');
        const result = run(jobs()['rigour-review']);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('no base');
    });

    it('run the full reviewer only with its login, and one pass only with a key', () => {
        standIns('{"status":"PASS"}');
        fs.writeFileSync(path.join(dir, 'rigour.yml'), 'version: 1\nreview:\n  reviewer:\n    reviewers: [api]\n    api: { url: "https://models.example.com/v1", model: some-model, key_env: MODEL_KEY }\n');
        const reviewer = jobs({ reviewer: 'api' })['rigour-review'];
        expect(run(reviewer).stdout).toContain('No MODEL_KEY in this pipeline');
        expect(read('log')).not.toContain('--reviewer');
        run(reviewer, { MODEL_KEY: 'k' });
        expect(read('log')).toContain('--json --reviewer --blind');
        run(jobs()['rigour-review'], { RIGOUR_API_KEY: 'k' });
        expect(read('log')).toContain('--json --deep --provider claude');
    });

    it('post with the token, and say why without one', () => {
        standIns('');
        const post = jobs()['rigour-post'];
        expect(run(post)).toMatchObject({ status: 0, stdout: expect.stringContaining('No RIGOUR_GITLAB_TOKEN') });
        expect(fs.existsSync(path.join(dir, 'log'))).toBe(false);
        run(post, { RIGOUR_GITLAB_TOKEN: 'glpat' });
        expect(read('log')).toContain(`rigour review-post --report ${REPORT} --max-comments 2 token=glpat`);
    });
});

describe('rigour setup --gitlab', () => {
    it('writes the jobs and a pipeline that includes them', () => {
        expect(setup().code).toBe(0);
        expect(yaml.parse(read('.gitlab-ci.yml'))).toEqual({ include: [{ local: '.gitlab/rigour.yml' }], workflow: { rules: [{ if: '$CI_PIPELINE_SOURCE == "merge_request_event"' }] } });
        expect(Object.keys(yaml.parse(read('.gitlab/rigour.yml')))).toEqual(['rigour-review', 'rigour-post']);
    });

    it("leaves the team's own pipeline alone and says what it lacks", () => {
        fs.writeFileSync(path.join(dir, '.gitlab-ci.yml'), 'test:\n  script: [make]\n');
        const { out } = setup();
        expect(read('.gitlab-ci.yml')).toBe('test:\n  script: [make]\n');
        expect(out).toContain('- local: .gitlab/rigour.yml');
        expect(out).toContain('merge_request_event');
        fs.writeFileSync(path.join(dir, '.gitlab-ci.yml'), read('.gitlab-ci.yml') + 'include:\n  - local: .gitlab/rigour.yml\n# merge_request_event\n');
        expect(setup().out).not.toContain('was not changed');
    });

    it('keeps a file a team edited unless forced, and refuses a judge the settings never pick', () => {
        setup();
        fs.writeFileSync(path.join(dir, '.gitlab/rigour.yml'), 'mine: 1\n');
        expect(setup().out).toContain('Kept .gitlab/rigour.yml');
        expect(read('.gitlab/rigour.yml')).toBe('mine: 1\n');
        setup({ force: true });
        expect(read('.gitlab/rigour.yml')).toContain('rigour-post');
        expect(setup({ reviewer: 'api' })).toMatchObject({ code: 2, out: expect.stringContaining('does not list api') });
    });
});
