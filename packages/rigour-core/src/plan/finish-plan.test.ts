/** Who the finish holds: the agent, for what an agent wrote, and nobody for the rest. */
import { describe, expect, it } from 'vitest';
import { finishPlan } from './finish-plan.js';
import { listBehaviours } from './plan-behaviours.js';
import { changePlan, planInForce, wroteUnder } from './plan-store.js';
import { approved, listed, repoWith } from './test-helpers.test-support.js';

const LONG = 60_000;
const FILES = { 'README.md': '# App\n', 'src/job.mjs': 'export function run(q) {\n    return q.jobs;\n}\n', 'src/café.mjs': 'export const a = 1;\n' };
const finish = (dir: string) => finishPlan(dir, { proofMs: 0 });

describe('the finish', () => {
    it('never tells an agent to undo what no agent was seen to write; the person is told', async () => {
        const repo = repoWith(FILES);
        approved(repo, '1. Skip when busy in `src/job.mjs`');
        repo.write('README.md', '# My own words\n');
        repo.write('src/job.mjs', 'export function run(q) {\n    if (q.busy) return [];\n    return q.jobs;\n}\n');
        const own = (await finish(repo.dir))!;
        expect(own.hold).toEqual([]);
        expect(own.finish.open).toEqual(['also changed outside the plan, by no agent Rigour saw: README.md']);
        wroteUnder(planInForce(repo.dir)!, ['README.md', 'src/job.mjs']);
        expect((await finish(repo.dir))!.hold).toEqual([expect.stringContaining('README.md is not in the plan. Undo your change to it'), expect.stringContaining('src/job.mjs:2 early return')]);
    }, LONG);

    it('holds the agent for a lock it put in a file the plan names, until it is listed or taken out', async () => {
        const job = 'def sync(row):\n    row["count"] += 1\n    return row\n';
        const locked = 'from threading import Lock\n\nimport redis\n\n_lock = Lock()\n\n\ndef sync(row):\n    with _lock:\n        row["count"] += 1\n    row["at"] = 1\n    return row\n';
        const repo = repoWith({ 'app/sync/job.py': job });
        const here = approved(repo, '1. Note when it ran in `app/sync/job.py`');
        wroteUnder(here, ['app/sync/job.py']);
        repo.write('app/sync/job.py', locked);
        expect((await finish(repo.dir))!.hold).toEqual(['app/sync/job.py:3 new dependency on redis: import redis. Not on your list: list it, or take it out.', 'app/sync/job.py:5 lock: _lock = Lock(). Not on your list: list it, or take it out.']);
        repo.write('app/sync/job.py', locked.replace('import redis\n\n', ''));
        listBehaviours(planInForce(repo.dir)!, [{ behaviour: 'one sync at a time', step: 'extra', where: 'app/sync/job.py: with _lock:' }]);
        const listedNow = (await finish(repo.dir))!;
        expect([listedNow.hold, listedNow.waiting.length]).toEqual([[], 1]);
    }, LONG);

    it('sees a changed file whose name is not plain ASCII', async () => {
        const repo = repoWith(FILES);
        wroteUnder(approved(repo, '1. Skip when busy in `src/job.mjs`'), ['src/café.mjs']);
        repo.write('src/café.mjs', 'export const a = 2;\n');
        expect((await finish(repo.dir))!.hold).toEqual([expect.stringContaining('src/café.mjs is not in the plan')]);
    }, LONG);

    it('is done with what the person said no to once it is taken out, though the same line stands elsewhere', async () => {
        const twin = 'export function other(q) {\n    if (!q) return;\n    return q.name;\n}\n';
        const repo = repoWith({ ...FILES, 'src/job.mjs': FILES['src/job.mjs'] + twin });
        const here = approved(repo, '1. Tidy `src/job.mjs`');
        wroteUnder(here, ['src/job.mjs']);
        repo.write('src/job.mjs', FILES['src/job.mjs'].replace('    return', '    if (!q) return;\n    return') + twin);
        const no = { by: 'pat@example.com', via: 'studio' as const, at: '' };
        changePlan(repo.dir, here.branch, plan => { plan.behaviours = [listed({ behaviour: 'nothing without a queue', where: [{ file: 'src/job.mjs', code: 'if (!q) return;' }], no })]; });
        expect((await finish(repo.dir))!.hold).toEqual([expect.stringContaining('the person said no to it')]);
        repo.write('src/job.mjs', FILES['src/job.mjs'].replace('q.jobs', 'q.jobs ?? null') + twin);
        expect((await finish(repo.dir))!.hold).toEqual([]);
    }, LONG);
});
