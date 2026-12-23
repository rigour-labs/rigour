import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { planDiff } from './plan-diff.js';
import { prove } from './plan-proof.js';
import { approved, listed, repoWith, type Repo } from './test-helpers.test-support.js';
import type { Behaviour } from './plan-store.js';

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
    return (await prove(here, planDiff(here)!, { timeoutMs: LONG })).get(behaviour.behaviour);
}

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

    it('a rule whose test of ordinary work needs the rule is not proven harmless', async () => {
        const repo = start();
        const proof = await proofOf(repo, { ...skip, rule: true, unchanged: { file: FILE, name: 'skips when busy' } }, () => {
            repo.write('src/job.mjs', BUSY);
            repo.write(FILE, node(`${ORDINARY}\n${SKIPS}`));
        });
        expect(proof).toMatchObject({ state: 'no-difference', note: expect.stringContaining('not a test of ordinary work') });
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
        const proof = (await prove({ ...here, plan: { ...here.plan, behaviours: [skip] } }, diff, { timeoutMs: LONG })).get(skip.behaviour)!;
        expect((await prove({ ...here, plan: { ...here.plan, behaviours: [{ ...skip, proof }] } }, diff, { timeoutMs: LONG })).size).toBe(0);
        repo.write(FILE, node(`${ORDINARY}\n${SKIPS}`));
        expect((await prove({ ...here, plan: { ...here.plan, behaviours: [{ ...skip, proof }] } }, planDiff(here)!, { timeoutMs: LONG })).size).toBe(1);
    }, LONG);
});

const pytest = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-m', 'pytest', '--version']).status === 0;
describe.skipIf(!pytest)('a Python project', () => {
    it('is proven the same way', async () => {
        const job = 'def run(queue):\n    return list(queue["jobs"])\n';
        const repo = repoWith({ 'job.py': job, 'tests/test_job.py': 'from job import run\n\n\ndef test_ordinary():\n    assert run({"jobs": [1]}) == [1]\n' });
        const here = approved(repo, '1. Skip when busy in `job.py`');
        repo.write('job.py', job.replace('    return', '    if queue.get("busy"):\n        return []\n    return'));
        repo.write('tests/test_job.py', 'from job import run\n\n\ndef test_ordinary():\n    assert run({"jobs": [1]}) == [1]\n\n\ndef test_busy():\n    assert run({"busy": True, "jobs": [1]}) == []\n');
        const at = (name: string) => ({ file: 'tests/test_job.py', name });
        here.plan.behaviours = [listed({ behaviour: 'skips', rule: true, test: at('test_busy'), unchanged: at('test_ordinary') }), listed({ behaviour: 'none', test: at('test_ordinary') })];
        const proofs = await prove(here, planDiff(here)!, { timeoutMs: LONG });
        expect([proofs.get('skips')?.state, proofs.get('none')?.state]).toEqual(['proven', 'no-difference']);
    }, LONG);
});
