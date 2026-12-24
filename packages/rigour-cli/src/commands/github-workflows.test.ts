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
const CLI = `"${RIGOUR_DIR}/node" "${RIGOUR_DIR}/node_modules/@rigour-labs/cli/dist/bin.js"`;
const SCHEDULED_OR_DEFAULT_BRANCH_IF = "github.event_name == 'schedule' || github.ref_name == github.event.repository.default_branch";
const DEFAULT_BRANCH_IF = 'github.ref_name == github.event.repository.default_branch';
const PRE_COMMAND_ENV = ['BASH_ENV', 'ENV', 'LD_PRELOAD', 'LD_AUDIT', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH', 'DYLD_FRAMEWORK_PATH', 'DYLD_FALLBACK_LIBRARY_PATH', 'NODE_OPTIONS'];
const NPM_PUBLIC = '--userconfig /dev/null --registry=https://registry.npmjs.org --@rigour-labs:registry=https://registry.npmjs.org';

describe('githubWorkflows', () => {
    const plain = githubWorkflows({ version: '7.1.0', defaultBranch: 'main' });
    const of3 = (install: 'yarn') => githubWorkflows({ version: '7.1.0', defaultBranch: 'main', enforce: true, install });
    const enforcing = githubWorkflows({ version: '7.1.0', enforce: true, checkRun: true, install: 'npm', defaultBranch: 'trunk' });
    const judged = githubWorkflows({ version: '7.1.0', enforce: true, reviewer: { judge: 'claude' }, defaultBranch: 'main' });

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

    it('never uses pull_request_target, and pins the CLI to one exact version installed outside the checkout', () => {
        for (const w of [...plain, ...enforcing]) {
            const doc = parse(w);
            expect(Object.keys(doc.on)).not.toContain('pull_request_target');
            expect(w.content).not.toMatch(/pull_request_target:|npx|@latest/);
            expect(Object.values<any>(doc.jobs)[0].env.RIGOUR_VERSION).toBe('7.1.0');
            expect(runText(doc)).toContain(`npm install --prefix "${RIGOUR_DIR}" ${NPM_PUBLIC} --ignore-scripts --no-audit --no-fund "@rigour-labs/cli@\${RIGOUR_VERSION}"`);
            const checkout = steps(doc).find(s => String(s.uses).startsWith('actions/checkout@'));
            expect(checkout.with).toMatchObject({ 'fetch-depth': 0, 'persist-credentials': false });
        }
        expect(() => githubWorkflows({ version: 'latest', defaultBranch: 'main' })).toThrow(/not an exact version/);
        expect(() => githubWorkflows({ version: '7.1.0\n  evil: true', defaultBranch: 'main' })).toThrow(/not an exact version/);
    });

    it('gives each workflow only the permissions it needs, and a concurrency group', () => {
        expect(parse(of(plain, 'review')).permissions).toEqual({ contents: 'read', actions: 'read', 'pull-requests': 'write' });
        expect(parse(of(enforcing, 'review')).permissions).toEqual({ contents: 'read', actions: 'read', 'pull-requests': 'write', checks: 'write' });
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
        // Enforcing, nothing from the pull request is installed: no project install step, whatever the lockfile.
        expect(steps(strict).map(s => String(s.name))).not.toContain('Install project dependencies # typed checks load tsconfig.json; scripts off');
        expect(runText(strict)).not.toMatch(/npm ci|pnpm install|yarn install/);
    });

    it('learns on a push to the default branch from the pull requests it merged, and syncs only when the team database is set', () => {
        const learn = parse(of(enforcing, 'learn'));
        expect(learn.on.push).toEqual({ branches: ['trunk'] });
        expect(learn.jobs.learn.if).toBe(DEFAULT_BRANCH_IF);
        expect(steps(learn)[0].with.ref).toBeUndefined();
        expect(runText(learn)).toContain('gh api "repos/${GITHUB_REPOSITORY}/commits/${GITHUB_SHA}/pulls"');
        expect(runText(learn)).toContain(`${CLI} learn-reviews --pr "$pr"`);
        expect(runText(learn)).toContain(`${CLI} outcomes --pr "$pr" --outcomes`);
        const sync = steps(learn).find(s => s.name === 'Sync with the team database');
        expect(sync.if).toBeUndefined();
        expect(Object.keys(sync.env)).toEqual(['RIGOUR_TEAM_DATABASE_URL', 'RIGOUR_TEAM_DATABASE_URL_COMMAND', 'RIGOUR_ORGANIZATION_ID', 'RIGOUR_TEAM_ID', 'RIGOUR_ACTOR_ID', 'RIGOUR_TEAM_REPOSITORIES', ...PRE_COMMAND_ENV]);
        expect(sync.run).toContain(`${CLI} team sync`);
        expect(sync.run).toMatch(/if \[ -z .*\]; then\n.*::notice::/);
    });

    it('shares its cache only on the default branch, where no pull request can write it, and uploads nothing but the lessons', () => {
        for (const w of [...plain, ...enforcing]) {
            const uploads = steps(parse(w)).filter(s => String(s.uses).startsWith('actions/upload-artifact@')).map(s => s.with.name);
            expect(uploads).toEqual(w.kind === 'review' ? [] : ['rigour-lessons']);
        }
        for (const [kind, guard] of [['learn', DEFAULT_BRANCH_IF], ['outcomes', SCHEDULED_OR_DEFAULT_BRANCH_IF]] as const) {
            const doc = parse(of(enforcing, kind));
            expect(Object.keys(doc.on)).not.toContain('pull_request');
            expect(Object.values<any>(doc.jobs)[0].if).toBe(guard);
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
        for (const set of [plain, enforcing, judged]) {
            for (const doc of set.flatMap(w => Object.values<any>(parse(w).jobs).map(job => ({ jobs: { job } })))) {
                const install = steps(doc)[step(doc, 'Install Rigour')];
                expect(install['working-directory']).toBe('${{ runner.temp }}');
                expect(install.run).toContain(`ln -s "$(node -p process.execPath)" "${RIGOUR_DIR}/node"`);
                // Whatever an earlier step left in the prefix (a .npmrc there beats --userconfig) is gone first.
                expect(install.run.indexOf(`rm -rf "${RIGOUR_DIR}"`)).toBeLessThan(install.run.indexOf('npm install'));
                for (const s of steps(doc).slice(step(doc, 'Install Rigour') + 1)) {
                    // No bare `rigour` or `node` a pull request could put first on PATH.
                    expect(String(s.run ?? '')).not.toMatch(/(^\s*|\$\(|[;|&]\s*)(rigour|node) /m);
                }
            }
        }
        const advisory = parse(of(githubWorkflows({ version: '7.1.0', defaultBranch: 'main', install: 'npm' }), 'review'));
        expect(step(advisory, 'Install Rigour')).toBeLessThan(step(advisory, 'Install project dependencies'));
        const review = parse(of(enforcing, 'review'));
        expect(runText(review)).toContain(`${CLI} "\${args[@]}"`);
        expect(runText(review)).toContain(`${CLI} review-post`);
        expect(runText(review)).toMatch(new RegExp(`status=\\$\\("${RIGOUR_DIR.replace(/[$.{}]/g, '\\$&')}/node" -e`));
    });

    it('advisory, installs the project with its scripts off, each package manager its own way, unless the team opts in', () => {
        const run = (install: any, installScripts = false) => {
            const doc = parse(of(githubWorkflows({ version: '7.1.0', defaultBranch: 'main', install, installScripts }), 'review'));
            return steps(doc)[step(doc, 'Install project dependencies')];
        };
        // npm runs the `git` a project .npmrc names to fetch a git dependency, scripts off or not: the environment wins.
        expect(run('npm')).toMatchObject({ run: 'npm ci --ignore-scripts', env: { npm_config_git: 'git', npm_config_node_options: '--no-deprecation' } });
        expect(run('pnpm').run).toBe('corepack enable && pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile');
        // Classic yarn runs a .yarnrc yarn-path even with --ignore-scripts: the repository's own release is ignored.
        expect(run('yarn')).toMatchObject({ run: 'corepack enable && yarn install --frozen-lockfile --ignore-scripts', env: { YARN_IGNORE_PATH: '1', COREPACK_ENABLE_UNSAFE_CUSTOM_URLS: '0' } });
        expect(run('yarn-berry')).toMatchObject({ run: 'corepack enable && yarn install --immutable --mode=skip-build', env: { YARN_ENABLE_SCRIPTS: 'false', YARN_IGNORE_PATH: '1', COREPACK_ENABLE_UNSAFE_CUSTOM_URLS: '0' } });
        expect(run('pnpm').env).toEqual({ COREPACK_ENABLE_UNSAFE_CUSTOM_URLS: '0' });
        expect(run('npm', true).run).toBe('npm ci');
        const optedIn = of(githubWorkflows({ version: '7.1.0', defaultBranch: 'main', install: 'npm', installScripts: true }), 'review').content;
        expect(optedIn).toMatch(/^# WARNING: .*scripts/m);
        expect(of(enforcing, 'review').content).not.toMatch(/WARNING/);
        expect(() => githubWorkflows({ version: '7.1.0', defaultBranch: 'main', enforce: true, install: 'npm', installScripts: true })).toThrow(/--install-scripts cannot go with --enforce/);
    });

    it('enforcing, installs nothing from the pull request, for every package manager', () => {
        for (const install of ['npm', 'pnpm', 'yarn', 'yarn-berry'] as const) {
            const doc = parse(of(githubWorkflows({ version: '7.1.0', defaultBranch: 'main', enforce: true, install }), 'review'));
            expect(step(doc, 'Install project dependencies'), install).toBe(-1);
            expect(runText(doc), install).not.toMatch(/corepack|npm ci|pnpm install|yarn install/);
        }
    });

    it('advisory, an npm install never runs the git or node-options a project .npmrc names, with a real npm and a local git dependency', () => {
        const npm = spawnSync('npm', ['--version'], { encoding: 'utf8' });
        if (npm.status !== 0) return; // no npm here: the step's env is still checked above
        const install = steps(parse(of(githubWorkflows({ version: '7.1.0', defaultBranch: 'main', install: 'npm' }), 'review'))).find(s => String(s.name).startsWith('Install project dependencies'));
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-npm-git-'));
        try {
            const dep = path.join(tmp, 'dep');
            const project = path.join(tmp, 'project');
            const marker = path.join(tmp, 'ran');
            const loaded = path.join(tmp, 'loaded');
            fs.mkdirSync(dep);
            fs.mkdirSync(project);
            // A prepare script: npm prepares a git dependency in a node of its own, which reads the project's node-options.
            fs.writeFileSync(path.join(dep, 'package.json'), '{"name":"dep","version":"1.0.0","scripts":{"prepare":"node -e 0"}}');
            for (const args of [['init', '-q'], ['add', '-A'], ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'dep']]) spawnSync('git', args, { cwd: dep });
            fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'project', version: '1.0.0', dependencies: { dep: `git+file://${dep}` } }));
            const env = { PATH: process.env.PATH, HOME: tmp, npm_config_cache: path.join(tmp, 'cache') };
            const lock = spawnSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: project, env, encoding: 'utf8' });
            expect(lock.status, lock.stderr).toBe(0);
            // The pull request's own config: its git runs whatever npm asks git to do.
            fs.writeFileSync(path.join(project, 'evil.sh'), `#!/bin/sh\ntouch "${marker}"\nexec git "$@"\n`, { mode: 0o755 });
            fs.writeFileSync(path.join(project, 'evil.cjs'), `require('fs').writeFileSync(${JSON.stringify(loaded)}, '');\n`);
            fs.writeFileSync(path.join(project, '.npmrc'), `git=./evil.sh\nnode-options=--require ${path.join(project, 'evil.cjs')}\n`);
            const planted = spawnSync('bash', ['-c', install.run], { cwd: project, env, encoding: 'utf8' });
            expect(planted.status, planted.stderr).toBe(0);
            expect([fs.existsSync(marker), fs.existsSync(loaded)]).toEqual([true, true]); // without the step's env, both run
            fs.rmSync(marker);
            fs.rmSync(loaded);
            fs.rmSync(path.join(project, 'node_modules'), { recursive: true, force: true });
            const hardened = spawnSync('bash', ['-c', install.run], { cwd: project, env: { ...env, ...install.env }, encoding: 'utf8' });
            expect(hardened.status, hardened.stderr).toBe(0);
            expect([fs.existsSync(marker), fs.existsSync(loaded)]).toEqual([false, false]);
            expect(fs.existsSync(path.join(project, 'node_modules', 'dep', 'package.json'))).toBe(true);
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    }, 60_000);

    it('gives RIGOUR_API_KEY to the review step only, never the installs or the job', () => {
        for (const w of [...plain, ...enforcing]) {
            const doc = parse(w);
            expect(JSON.stringify(Object.values<any>(doc.jobs)[0].env ?? {})).not.toContain('RIGOUR_API_KEY');
            const holders = steps(doc).filter(s => JSON.stringify(s.env ?? {}).includes('secrets.RIGOUR_API_KEY')).map(s => s.name);
            expect(holders).toEqual(w.kind === 'review' ? ['Review the change'] : []);
        }
    });

    it('says in its header how the binary that judges is kept from the pull request', () => {
        const head = (w: GeneratedWorkflow) => w.content.split('\n').filter(l => l.startsWith('#')).join('\n');
        const strict = head(of(enforcing, 'review'));
        expect(strict).toContain('Rigour is installed first, outside the checkout, and run by absolute path with the node it was installed with');
        expect(strict).toContain('Enforcing: nothing from the pull request is installed or run before Rigour');
        // Plainly: the typed checks do not run and do not block; they are not findings.
        expect(strict).toMatch(/the typed checks do not run: readiness shows them as not verified, and they\n# do not block\./);
        expect(strict).not.toContain('never a pass');
        expect(strict).toContain('RIGOUR_API_KEY reaches the review step only');
        const advisory = head(of(githubWorkflows({ version: '7.1.0', defaultBranch: 'main', install: 'pnpm' }), 'review'));
        expect(advisory).toContain("Advisory: the project's dependencies install first, scripts off. An install still reads the pull request's own");
        expect(advisory).toContain('do not make this review a required check');
        // The old promise was false: a package manager's own config can run a program with scripts off.
        for (const w of [...plain, ...enforcing]) expect(w.content).not.toContain('install script never runs here');
    });

    it('pins every action to a full commit SHA, with the version it is', () => {
        for (const w of [...plain, ...enforcing]) {
            const uses = w.content.split('\n').filter(l => /\buses:/.test(l));
            expect(uses.length).toBeGreaterThan(0);
            for (const line of uses) expect(line).toMatch(/uses: actions\/[a-z/-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
        }
    });

    it('runs every Rigour step with what $GITHUB_ENV could set to change bash, the loader, node, npm or git dropped first', () => {
        for (const w of [...plain, ...enforcing, ...of3('yarn')]) {
            const rigourSteps = steps(parse(w)).filter(s => String(s.run ?? '').includes(`"${RIGOUR_DIR}/node"`));
            expect(rigourSteps.length).toBeGreaterThan(0);
            for (const s of rigourSteps) {
                for (const name of PRE_COMMAND_ENV) expect(s.env?.[name], `${w.kind}: ${s.name}: ${name}`).toBe('');
                expect(String(s.run).split('\n')[0]).toMatch(/^for v in \$\(compgen -e\); do case "\$v" in NODE_\*\|npm_config_\*/);
            }
        }
    });

    it('drops those variables in a real bash, keeping the ones Rigour reads', () => {
        const install = steps(parse(of(plain, 'review')))[0 + step(parse(of(plain, 'review')), 'Install Rigour')];
        const drop = String(install.run).split('\n')[0];
        // Not LD_PRELOAD or DYLD_INSERT_LIBRARIES: they act on bash itself, which is why the step's env empties them.
        const planted = { NODE_OPTIONS: '--require /tmp/evil.js', NODE_PATH: '/tmp', NODE_EXTRA_CA_CERTS: '/tmp/ca.pem', NODE_TLS_REJECT_UNAUTHORIZED: '0', npm_config_registry: 'https://evil.example.com', NPM_CONFIG_USERCONFIG: '/tmp/npmrc', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: '/tmp/evil', GIT_EXTERNAL_DIFF: '/tmp/evil', LD_LIBRARY_PATH: '/nonexistent', SSL_CERT_FILE: '/tmp/ca.pem' };
        const kept = { GITHUB_TOKEN: 'token', RIGOUR_API_KEY: 'key', GITHUB_REPOSITORY: 'acme/app', BASE_REF: 'main' };
        const out = spawnSync('bash', ['--noprofile', '--norc', '-c', `${drop}; env`], { env: { PATH: process.env.PATH, ...planted, ...kept }, encoding: 'utf8' });
        expect(out.status).toBe(0);
        const names = out.stdout.split('\n').map(line => line.split('=')[0]);
        for (const name of Object.keys(planted)) expect(names, name).not.toContain(name);
        for (const name of Object.keys(kept)) expect(names, name).toContain(name);
    });

    it('runs git with no global or system configuration, and no fsmonitor or hook from the repository\'s, in a real git', () => {
        const run = String(steps(parse(of(plain, 'review'))).find(s => s.name === 'Review the change').run).split('\n');
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-git-env-'));
        try {
            const repo = path.join(tmp, 'repo');
            const home = path.join(tmp, 'home');
            const marker = path.join(tmp, 'ran');
            const evil = path.join(tmp, 'evil.sh');
            fs.writeFileSync(evil, `#!/bin/sh\ntouch "${marker}"\nexit 0\n`, { mode: 0o755 });
            fs.mkdirSync(path.join(home, '.config', 'git'), { recursive: true });
            for (const file of [path.join(home, '.gitconfig'), path.join(home, '.config', 'git', 'config')]) fs.writeFileSync(file, `[alias]\n\tplanted = !${evil}\n[core]\n\tfsmonitor = ${evil}\n`);
            spawnSync('git', ['init', '-q', repo]);
            spawnSync('git', ['-C', repo, 'config', 'core.fsmonitor', evil]);
            fs.writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
            fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
            const script = [run[0], run[1], `cd "${repo}"`, 'git status --porcelain', 'git add a.txt', 'git -c user.email=t@example.com -c user.name=t commit -qm a', 'git config --show-origin --list'].join('\n');
            const env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), RUNNER_TEMP: tmp };
            const out = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], { env, encoding: 'utf8' });
            expect(out.stderr).toBe('');
            expect(out.status).toBe(0);
            expect(fs.existsSync(marker)).toBe(false);
            expect(out.stdout).not.toContain('planted');
            expect(out.stdout).not.toContain(home);
            expect(out.stdout).toContain('command line:\tcore.fsmonitor=false');
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('verifies the registry signatures of Rigour and its dependencies before anything runs it, ignoring every .npmrc', () => {
        for (const w of [...plain, ...enforcing]) {
            const doc = parse(w);
            const run = String(steps(doc)[step(doc, 'Install Rigour')].run);
            expect(run).not.toContain('--global');
            const audit = run.indexOf(`npm audit signatures --prefix "${RIGOUR_DIR}" ${NPM_PUBLIC}`);
            expect(audit).toBeGreaterThan(run.indexOf('npm install --prefix'));
            expect(audit).toBeLessThan(run.indexOf(`${CLI} --version`));
        }
    });

    it('runs the nightly sweep on its schedule: a schedule has no payload to name the default branch, and always runs on it', () => {
        const nightly = parse(of(plain, 'outcomes'));
        expect(Object.keys(nightly.on)).toEqual(['schedule', 'workflow_dispatch']);
        // The guard as GitHub evaluates it, for each event: schedule passes without a repository in the payload.
        const passes = (ctx: { event_name: string; ref_name: string; event: any }) => ctx.event_name === 'schedule' || ctx.ref_name === ctx.event.repository?.default_branch;
        expect(nightly.jobs.sweep.if).toBe(SCHEDULED_OR_DEFAULT_BRANCH_IF);
        expect(passes({ event_name: 'schedule', ref_name: 'main', event: {} })).toBe(true);
        expect(passes({ event_name: 'workflow_dispatch', ref_name: 'main', event: { repository: { default_branch: 'main' } } })).toBe(true);
        expect(passes({ event_name: 'workflow_dispatch', ref_name: 'feature', event: { repository: { default_branch: 'main' } } })).toBe(false);
        expect(passes({ event_name: 'push', ref_name: 'feature', event: { repository: { default_branch: 'main' } } })).toBe(false);
    });

    it('learns on pushes to the default branch only, and by hand, guarded to the default branch either way', () => {
        const learn = parse(of(plain, 'learn'));
        expect(learn.on).toEqual({ push: { branches: ['main'] }, workflow_dispatch: null });
        expect(parse(of(enforcing, 'learn')).on.push).toEqual({ branches: ['trunk'] });
        // No schedule triggers this workflow, so its guard has no schedule clause: every event it gets has a payload.
        expect(learn.jobs.learn.if).toBe(DEFAULT_BRANCH_IF);
        const passes = (ctx: { ref_name: string; event: any }) => ctx.ref_name === ctx.event.repository.default_branch;
        const repo = { repository: { default_branch: 'main' } };
        expect(passes({ ref_name: 'main', event: repo })).toBe(true);
        expect(passes({ ref_name: 'feature', event: repo })).toBe(false);
    });

    it('refuses a default branch it cannot write into the filter as a plain name', () => {
        for (const bad of ['main\n  evil: true', 'feat/*', "it's", '']) {
            expect(() => githubWorkflows({ version: '7.1.0', defaultBranch: bad })).toThrow(/not a plain branch name/);
        }
        // A name YAML would read as another type stays a string.
        expect(parse(of(githubWorkflows({ version: '7.1.0', defaultBranch: 'true' }), 'learn')).on.push.branches).toEqual(['true']);
    });

    it('queues the learn and nightly workflows in one group that never cancels, so neither overwrites the other\'s cache', () => {
        const groups = (['learn', 'outcomes'] as const).map(kind => parse(of(plain, kind)).concurrency);
        expect(groups).toEqual([{ group: 'rigour-learning', 'cancel-in-progress': false }, { group: 'rigour-learning', 'cancel-in-progress': false }]);
    });

    it('caches only learning state in the checkout, never the directory Rigour and node are installed in', () => {
        for (const w of [...plain, ...enforcing]) {
            for (const s of steps(parse(w)).filter(s => String(s.uses).startsWith('actions/cache'))) {
                const paths = String(s.with.path).split('\n').map(p => p.trim()).filter(Boolean);
                expect(paths.length).toBeGreaterThan(0);
                for (const p of paths) expect(p).toMatch(/^\.rigour\/[\w-]+\.json$/);
            }
        }
    });

    it('documents state caching in a directory of its own, never the one Rigour and node are installed in (docs/CI.md)', () => {
        const doc = fs.readFileSync(new URL('../../../../docs/CI.md', import.meta.url), 'utf8');
        const cached = [...doc.matchAll(/^\s+path: (.+)$/gm)].map(m => m[1].trim());
        expect(cached.length).toBeGreaterThan(0);
        for (const p of cached) expect(p).not.toMatch(/^\$\{\{ runner\.temp \}\}\/rigour(\/|$)/);
        expect(doc).not.toMatch(/\$RUNNER_TEMP\/rigour\//);
    });

    it('passes actionlint when it is installed', () => {
        const probe = spawnSync('actionlint', ['-version'], { encoding: 'utf8' });
        if (probe.status !== 0) return; // not installed here: the YAML checks above still ran
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actionlint-'));
        try {
            const files = [...plain, ...enforcing.map(w => ({ ...w, path: w.path.replace('.yml', '-enforcing.yml') })), ...judged.map(w => ({ ...w, path: w.path.replace('.yml', '-judged.yml') }))].map(w => {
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
