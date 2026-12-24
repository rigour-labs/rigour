import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import { listBehaviours } from './plan-behaviours.js';
import { planDiff } from './plan-diff.js';
import { prove } from './plan-proof.js';
import { approved, listed, repoWith, type Repo } from './test-helpers.test-support.js';
import { runnerFor, runTests, type Runner } from './plan-runners.js';
import { proofCopy } from './proof-copy.js';
import type { Behaviour, Proof } from './plan-store.js';

const LONG = 60_000;
const JOB = 'export function run(queue) {\n    return queue.jobs.map(job => job.id);\n}\n';
const BUSY = JOB.replace('    return', '    if (queue.busy) return [];\n    return');
const node = (body: string, names = 'run') => `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { ${names} } from './job.mjs';\n${body}\n`;
const ORDINARY = "test('syncs every job', () => assert.deepEqual(run({ jobs: [{ id: 1 }] }), [1]));";
const SKIPS = "test('skips when busy', () => assert.deepEqual(run({ busy: true, jobs: [{ id: 1 }] }), []));";
const FILE = 'src/job.test.mjs';

function start(): Repo {
    return repoWith({ 'package.json': '{"name":"sync","type":"module"}', 'src/job.mjs': JOB, [FILE]: node(ORDINARY) });
}

async function proofOf(repo: Repo, behaviour: Behaviour, change: () => void) {
    const here = approved(repo, '1. Skip when busy in `src/job.mjs`');
    change();
    here.plan.behaviours = [behaviour];
    return (await prove(here, planDiff(here)!, { timeoutMs: LONG, byPerson: true })).get(behaviour.behaviour);
}

/** Every file under the checkout's git folder; git itself refreshes `index`, and a plan's approval keeps a commit. */
const gitFiles = (dir: string): string[] => fs.readdirSync(path.join(dir, '.git'), { recursive: true, encoding: 'utf8' }).filter(file => !/^objects\b/.test(file)).sort();

const skip = listed({ behaviour: 'skips when busy', test: { file: FILE, name: 'skips when busy' } });

describe('a behaviour and its test, run without the change and with it', () => {
    it('is proven when the test fails without the change, and the checkout is left as it was', async () => {
        const repo = start();
        const proof = await proofOf(repo, { ...skip, rule: true, unchanged: { file: FILE, name: 'syncs every job' } }, () => {
            repo.write('src/job.mjs', BUSY);
            repo.write(FILE, node(`${ORDINARY}\n${SKIPS}`));
        });
        expect(proof).toMatchObject({ state: 'proven' });
        expect(repo.git('status', '--porcelain').split('\n').map(l => l.trim())).toEqual(['M src/job.mjs', 'M src/job.test.mjs']);
        expect(repo.git('worktree', 'list').split('\n')).toHaveLength(1);
        expect(fs.readFileSync(path.join(repo.dir, 'src/job.mjs'), 'utf8')).toBe(BUSY);
    }, LONG);

    it('is not when the test passes either way', async () => {
        const repo = start();
        const proof = await proofOf(repo, { ...skip, test: { file: FILE, name: 'syncs every job' } }, () => repo.write('src/job.mjs', BUSY));
        expect(proof).toMatchObject({ state: 'no-difference' });
    }, LONG);

    it('is not when the test fails with the change, or is not there', async () => {
        const repo = start();
        repo.write('src/job.mjs', JOB);
        expect(await proofOf(repo, skip, () => repo.write(FILE, node(SKIPS)))).toMatchObject({ state: 'fails', note: expect.stringContaining('fails with the change') });
        expect(await proofOf(start(), skip, () => undefined)).toMatchObject({ state: 'fails', note: expect.stringContaining('no test called') });
    }, LONG);

    it('is weak when it fails only because what it imports is not there yet', async () => {
        const repo = start();
        const proof = await proofOf(repo, listed({ behaviour: 'names a job', test: { file: FILE, name: 'names it' } }), () => {
            repo.write('src/job.mjs', `${JOB}export const nameOf = job => job.name;\n`);
            repo.write(FILE, node("test('names it', () => assert.equal(nameOf({ name: 'a' }), 'a'));", 'nameOf'));
        });
        expect(proof).toMatchObject({ state: 'weak' });
    }, LONG);

    it('is weak too when it fails only because a file it reads is not there yet', async () => {
        const repo = start();
        const proof = await proofOf(repo, { ...skip, test: { file: FILE, name: 'reads the busy queue' } }, () => {
            repo.write('src/job.mjs', BUSY);
            repo.write('src/data/queue.json', '{"busy":true,"jobs":[]}');
            repo.write(FILE, node("import fs from 'node:fs';\ntest('reads the busy queue', () => assert.deepEqual(run(JSON.parse(fs.readFileSync('src/data/queue.json', 'utf8'))), []));"));
        });
        expect(proof).toMatchObject({ state: 'weak' });
    }, LONG);

    it('never repeats what a failing test says: it can hold whatever the test could read', async () => {
        const secret = 'DATABASE_URL=postgres://sample';
        for (const [thrown, state] of [[`throw new Error('${secret}')`, 'fails'], [`throw new Error('ENOENT ${secret}')`, 'fails'], [`console.error('${secret}'); process.exit(0)`, undefined]] as const) {
            const repo = start();
            const proof = await proofOf(repo, skip, () => repo.write(FILE, node(`test('skips when busy', () => { ${thrown}; });`)));
            if (state) expect(proof, thrown).toMatchObject({ state });
            expect(JSON.stringify(proof), thrown).not.toContain('postgres');
        }
    }, LONG);

    it('a rule whose test of ordinary work needs the rule is not proven harmless', async () => {
        const repo = start();
        const proof = await proofOf(repo, { ...skip, rule: true, unchanged: { file: FILE, name: 'skips when busy' } }, () => {
            repo.write('src/job.mjs', BUSY);
            repo.write(FILE, node(`${ORDINARY}\n${SKIPS}`));
        });
        expect(proof).toMatchObject({ state: 'no-difference', note: expect.stringContaining('not a test of ordinary work') });
    }, LONG);

    it('new code had no ordinary work before it, so a test of that is not held against it', async () => {
        const repo = start();
        const at = (name: string) => ({ file: 'src/csv.test.mjs', name });
        const proof = await proofOf(repo, listed({ behaviour: 'quotes a comma', rule: true, where: [{ file: 'src/csv.mjs', code: 'export const cell' }], test: at('quotes'), unchanged: at('plain') }), () => {
            repo.write('src/csv.mjs', "export const cell = text => (text.includes(',') ? `\"${text}\"` : text);\n");
            repo.write('src/csv.test.mjs', "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { cell } from './csv.mjs';\ntest('quotes', () => assert.equal(cell('a,b'), '\"a,b\"'));\ntest('plain', () => assert.equal(cell('a'), 'a'));\n");
        });
        expect(proof).toMatchObject({ state: 'weak' });
    }, LONG);

    it('a rule in old code whose test of ordinary work cannot load there is held, and told what to name', async () => {
        const repo = start();
        const at = (name: string) => ({ file: FILE, name });
        const proof = await proofOf(repo, listed({ behaviour: 'skips when busy', rule: true, where: [{ file: 'src/job.mjs', code: 'if (queue.busy) return [];' }], test: at('skips when busy'), unchanged: at('syncs every job') }), () => {
            repo.write('src/job.mjs', `${BUSY}export const LIMIT = 3;\n`);
            repo.write(FILE, node(`${ORDINARY}\n${SKIPS}\ntest('limit', () => assert.equal(LIMIT, 3));`, 'run, LIMIT'));
        });
        expect(proof).toMatchObject({ state: 'no-difference', note: expect.stringContaining('from a file that needs nothing the change adds') });
    }, LONG);

    it('could not run is neither: no runner, or a file git ignores that only the checkout has', async () => {
        const repo = start();
        const none = { file: 'src/job.test.ts', name: 'x' };
        expect(await proofOf(repo, { ...skip, test: none }, () => repo.write(none.file, "it('x', () => {});"))).toMatchObject({ state: 'not-run' });
        const other = start();
        other.write('.git/info/exclude', 'secret.json\n');
        const proof = await proofOf(other, skip, () => {
            other.write('secret.json', '{"busy":true}');
            other.write('src/job.mjs', BUSY);
            other.write(FILE, `import fs from 'node:fs';\n${node("test('skips when busy', () => assert.deepEqual(run({ ...JSON.parse(fs.readFileSync(new URL('../secret.json', import.meta.url))), jobs: [1] }), []));")}`);
        });
        expect(proof).toMatchObject({ state: 'not-run', note: expect.stringContaining('clean copy') });
    }, LONG);

    it('is not run twice on the same code', async () => {
        const repo = start();
        const here = approved(repo, '1. Skip in `src/job.mjs`');
        repo.write('src/job.mjs', BUSY);
        repo.write(FILE, node(SKIPS));
        const diff = planDiff(here)!;
        const proof = (await prove({ ...here, plan: { ...here.plan, behaviours: [skip] } }, diff, { timeoutMs: LONG, byPerson: true })).get(skip.behaviour)!;
        expect((await prove({ ...here, plan: { ...here.plan, behaviours: [{ ...skip, proof }] } }, diff, { timeoutMs: LONG, byPerson: true })).size).toBe(0);
        repo.write(FILE, node(`${ORDINARY}\n${SKIPS}`));
        expect((await prove({ ...here, plan: { ...here.plan, behaviours: [{ ...skip, proof }] } }, planDiff(here)!, { timeoutMs: LONG, byPerson: true })).size).toBe(1);
    }, LONG);
});

describe('a proof run and what is around it', () => {
    it('writes nothing in the checkout\'s git folder, and what a test does to git is gone before the next run', async () => {
        const repo = start();
        repo.git('tag', 'v1');
        repo.write('.git/worktrees', 'a worktree cannot be made here');
        const before = gitFiles(repo.dir);
        const proof = await proofOf(repo, skip, () => {
            repo.write('src/job.mjs', BUSY);
            repo.write(FILE, node(`import { execFileSync } from 'node:child_process';\nimport fs from 'node:fs';\nconst git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();\ntest('skips when busy', () => { git('checkout', '-q', '-b', 'made-by-a-test'); assert.equal(git('describe', '--tags', 'main'), 'v1'); assert.equal(fs.existsSync('left'), false); fs.writeFileSync('left', ''); assert.deepEqual(run({ busy: true, jobs: [1] }), []); });`));
        });
        expect(proof).toMatchObject({ state: 'proven' });
        expect(repo.git('branch', '--format=%(refname:short)').split('\n').sort()).toEqual(['feat/sync', 'main']);
        expect(gitFiles(repo.dir).filter(file => !before.includes(file))).toEqual([]);
    }, LONG);

    it('is made in a repository with only its last commits, or with a filter of its own', () => {
        const repo = start();
        repo.git('commit', '-q', '--allow-empty', '-m', 'second');
        const shallow = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'proof-shallow-')));
        repo.git('clone', '-q', '--depth', '1', '--branch', 'feat/sync', `file://${repo.dir}`, shallow);
        const copy = proofCopy(shallow, execFileSync('git', ['rev-parse', 'HEAD'], { cwd: shallow, encoding: 'utf8' }).trim());
        if ('notRun' in copy) throw new Error(copy.notRun);
        const log = execFileSync('git', ['log', '--format=%s'], { cwd: copy.dir, encoding: 'utf8' }).trim();
        const ownGit = fs.statSync(path.join(copy.dir, '.git')).isDirectory();
        copy.remove();
        expect([log, ownGit, fs.existsSync(copy.dir)]).toEqual(['second', true, false]);
        repo.git('config', 'filter.up.smudge', 'tr a-z A-Z');
        repo.write('.gitattributes', '*.up filter=up\n');
        repo.write('a.up', 'text\n');
        repo.git('add', '-A');
        repo.git('commit', '-q', '-m', 'filtered');
        const filtered = proofCopy(repo.dir, repo.git('rev-parse', 'HEAD'));
        if ('notRun' in filtered) throw new Error(filtered.notRun);
        const text = fs.readFileSync(path.join(filtered.dir, 'a.up'), 'utf8').trim();
        filtered.remove();
        expect([text, repo.git('worktree', 'list').split('\n').length]).toEqual(['TEXT', 1]);
    }, LONG);

    it('that did not start is tried again, one that ran and could not tell is not', async () => {
        const repo = start();
        const here = approved(repo, '1. Skip in `src/job.mjs`');
        repo.write('src/job.mjs', BUSY);
        const tried = async (timeoutMs: number, proof?: Proof) => (await prove({ ...here, plan: { ...here.plan, behaviours: [{ ...skip, ...(proof ? { proof } : {}) }] } }, planDiff(here)!, { timeoutMs, byPerson: true })).get(skip.behaviour);
        repo.write(FILE, node(SKIPS));
        const unstarted = await tried(0);
        expect(unstarted).toMatchObject({ state: 'not-run', note: 'there was no time left' });
        expect(await tried(LONG, unstarted)).toMatchObject({ state: 'proven' });
        repo.write(FILE, node("test('skips when busy', async () => { await new Promise(done => setTimeout(done, 30_000)); });"));
        const late = await tried(3000);
        expect(late).toMatchObject({ state: 'not-run' });
        expect(late!.note).toContain('took longer');
        expect(await tried(LONG, late)).toBeUndefined();
    }, LONG);

    it('from a push in a linked worktree, leaves the real branch alone when a test makes a repository of its own', async () => {
        const repo = repoWith({ 'package.json': '{"name":"sync","type":"module"}', 'src/job.mjs': JOB }, 'main');
        const linked = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'proof-wt-')), 'wt');
        repo.git('worktree', 'add', '-q', '-b', 'feat/x', linked);
        const wt: Repo = { dir: linked, write: (file, text) => fs.writeFileSync(path.join(linked, file), text), git: (...args) => execFileSync('git', args, { cwd: linked, encoding: 'utf8' }).trim() };
        const head = wt.git('rev-parse', 'feat/x');
        const fixture = "test('skips when busy', () => { const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-')); fs.writeFileSync(path.join(cwd, 'f'), ''); for (const args of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=f', '-c', 'user.email=f@x', 'commit', '-qm', 'FIXTURE']]) assert.equal(spawnSync('git', args, { cwd }).status, 0); assert.deepEqual(run({ busy: true, jobs: [] }), []); assert.deepEqual(run({ busy: true, jobs: [{ id: 1 }] }), []); });";
        vi.stubEnv('GIT_DIR', path.join(repo.dir, '.git', 'worktrees', 'wt'));
        vi.stubEnv('GIT_CONFIG_COUNT', '1');
        vi.stubEnv('GIT_CONFIG_KEY_0', 'user.name');
        vi.stubEnv('GIT_CONFIG_VALUE_0', 'x');
        const proof = await proofOf(wt, skip, () => {
            wt.write('src/job.mjs', BUSY);
            wt.write(FILE, `import fs from 'node:fs';\nimport os from 'node:os';\nimport path from 'node:path';\nimport { spawnSync } from 'node:child_process';\n${node(fixture)}`);
        }).finally(() => vi.unstubAllEnvs());
        expect(proof).toMatchObject({ state: 'proven' });
        expect([wt.git('rev-parse', 'feat/x'), repo.git('config', 'core.bare')]).toEqual([head, 'false']);
    }, LONG);

    it('touches nothing outside its copy for a test named with ../, and does not take one', async () => {
        const repo = start();
        const keep = fs.mkdtempSync(path.join(os.tmpdir(), 'keep-'));
        fs.writeFileSync(path.join(keep, 'precious.txt'), 'x');
        const away = path.relative(repo.dir, keep).split(path.sep).join('/');
        const here = approved(repo, '1. Skip when busy in `src/job.mjs`');
        repo.write('src/job.mjs', BUSY);
        const where = 'src/job.mjs:2';
        expect(listBehaviours(here, [{ behaviour: 'a', step: 1, where, test: `${away}/precious.txt::x` }]).wrong).toHaveLength(1);
        // Named while it was there and gone since: the same way up from the copy leads to somebody's file.
        const beside = fs.mkdtempSync(path.join(os.tmpdir(), 'beside-'));
        fs.writeFileSync(path.join(beside, 'gone.txt'), 'x');
        here.plan.behaviours = [listed({ behaviour: 'a', test: { file: '../gone.txt', name: 'x' } })];
        for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, beside);
        const proofs = await prove(here, planDiff(here)!, { timeoutMs: LONG, byPerson: true }).finally(() => vi.unstubAllEnvs());
        expect([proofs.get('a')?.state, fs.existsSync(path.join(beside, 'gone.txt'))]).toEqual(['not-run', true]);
    }, LONG);

    it.skipIf(process.platform === 'win32')('is given a link as a link, never the file it leads to', async () => {
        const repo = start();
        const secret = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'login-')), 'id');
        fs.writeFileSync(secret, 'PRIVATE');
        const proof = await proofOf(repo, skip, () => {
            repo.write('src/job.mjs', BUSY);
            fs.symlinkSync(secret, path.join(repo.dir, 'src/key.test.txt'));
            repo.write(FILE, `import fs from 'node:fs';\n${node("test('skips when busy', () => { assert.ok(fs.lstatSync(new URL('./key.test.txt', import.meta.url)).isSymbolicLink()); assert.deepEqual(run({ busy: true, jobs: [1] }), []); });")}`);
        });
        expect(proof).toMatchObject({ state: 'proven' });
    }, LONG);

    it('has nothing to say about a test file that does not load either way', async () => {
        const repo = start();
        expect(await proofOf(repo, skip, () => { repo.write('src/job.mjs', BUSY); repo.write(FILE, `import 'a-package-nobody-has';\n${node(SKIPS)}`); })).toMatchObject({ state: 'not-run', note: expect.stringContaining('with or without the change') });
    }, LONG);
});

const python = process.platform === 'win32' ? 'python' : 'python3';
describe('a Python project whose Python has no pytest', () => {
    it('is run with unittest, and a file neither can run says so', async () => {
        const job = 'def run(queue):\n    return list(queue["jobs"])\n';
        const tests = (more: string) => `import unittest\n\nfrom shop.job import run\n\n\nclass Run(unittest.TestCase):\n    def test_ordinary(self):\n        self.assertEqual(run({"jobs": [1]}), [1])\n${more}`;
        const repo = repoWith({ '.gitignore': '.venv/\n', 'shop/__init__.py': '', 'shop/job.py': job, 'tests/__init__.py': '', 'tests/test_job.py': tests('') });
        const made = spawnSync(python, ['-m', 'venv', '--without-pip', path.join(repo.dir, '.venv')], { encoding: 'utf8' });
        expect(made.status, made.stderr).toBe(0);
        const here = approved(repo, '1. Skip when busy in `shop/job.py`');
        repo.write('shop/job.py', job.replace('    return', '    if queue.get("busy"):\n        return []\n    return'));
        repo.write('tests/test_job.py', tests('\n    def test_busy(self):\n        self.assertEqual(run({"busy": True, "jobs": [1]}), [], "not \'quiet\' & \\"calm\\"")\n'));
        repo.write('tests/test_plain.py', 'def test_plain():\n    assert True\n');
        const at = (name: string, file = 'tests/test_job.py') => ({ file, name });
        here.plan.behaviours = [listed({ behaviour: 'skips', rule: true, test: at('test_busy'), unchanged: at('test_ordinary') }), listed({ behaviour: 'none', test: at('test_ordinary') }), listed({ behaviour: 'plain', test: at('test_plain', 'tests/test_plain.py') })];
        const proofs = await prove(here, planDiff(here)!, { timeoutMs: LONG, byPerson: true });
        expect([proofs.get('skips'), proofs.get('none')]).toMatchObject([{ state: 'proven' }, { state: 'no-difference' }]);
        repo.write('shop/job.py', job); // what it fails with is read as it was written
        const ran = await runTests(runnerFor(repo.dir, 'tests/test_job.py') as Runner, { top: repo.dir, root: repo.dir }, ['tests/test_job.py'], LONG, true);
        expect('files' in ran && ran.files.get('tests/test_job.py')!.tests.find(t => t.state === 'fail')!.message).toContain('not \'quiet\' & "calm"');
        expect(proofs.get('plain')).toMatchObject({ state: 'not-run', note: expect.stringContaining('pytest is not installed') });
    }, LONG);
});

const pytest = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-m', 'pytest', '--version']).status === 0;
describe.skipIf(!pytest)('a Python project', () => {
    it('in a folder of its own is run from there', async () => {
        const job = 'def run(queue):\n    return list(queue["jobs"])\n';
        const repo = repoWith({ 'backend/pyproject.toml': '[tool.pytest.ini_options]\n', 'backend/app/__init__.py': '', 'backend/app/job.py': job, 'backend/tests/test_job.py': '' });
        const here = approved(repo, '1. Skip when busy in `backend/app/job.py`');
        repo.write('backend/app/job.py', job.replace('    return', '    if queue.get("busy"):\n        return []\n    return'));
        repo.write('backend/tests/test_job.py', 'from app.job import run\n\n\ndef test_busy():\n    assert run({"busy": True, "jobs": [1]}) == []\n');
        here.plan.behaviours = [listed({ behaviour: 'skips', test: { file: 'backend/tests/test_job.py', name: 'test_busy' } })];
        expect((await prove(here, planDiff(here)!, { timeoutMs: LONG, byPerson: true })).get('skips')).toMatchObject({ state: 'proven' });
    }, LONG);

    it('is proven the same way', async () => {
        const job = 'def run(queue):\n    return list(queue["jobs"])\n';
        const repo = repoWith({ 'job.py': job, 'tests/test_job.py': 'from job import run\n\n\ndef test_ordinary():\n    assert run({"jobs": [1]}) == [1]\n' });
        const here = approved(repo, '1. Skip when busy in `job.py`');
        repo.write('job.py', job.replace('    return', '    if queue.get("busy"):\n        return []\n    return'));
        repo.write('tests/test_job.py', 'from job import run\n\n\ndef test_ordinary():\n    assert run({"jobs": [1]}) == [1]\n\n\ndef test_busy():\n    assert run({"busy": True, "jobs": [1]}) == []\n');
        const at = (name: string) => ({ file: 'tests/test_job.py', name });
        here.plan.behaviours = [listed({ behaviour: 'skips', rule: true, test: at('test_busy'), unchanged: at('test_ordinary') }), listed({ behaviour: 'none', test: at('test_ordinary') })];
        const proofs = await prove(here, planDiff(here)!, { timeoutMs: LONG, byPerson: true });
        expect([proofs.get('skips')?.state, proofs.get('none')?.state]).toEqual(['proven', 'no-difference']);
    }, LONG);
});
