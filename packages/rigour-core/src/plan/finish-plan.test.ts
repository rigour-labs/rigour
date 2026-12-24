/** Who the finish holds: the agent, for what an agent wrote, and nobody for the rest. */
import { describe, expect, it } from 'vitest';
import { finishPlan } from './finish-plan.js';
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
