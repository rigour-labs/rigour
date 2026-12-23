import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { newBehaviour, unlisted } from './new-behaviour.js';
import type { PlanDiff } from './plan-diff.js';

/** The change from `before` to `after` of one file, as a plain line diff would have it. */
function changed(file: string, before: string, after: string) {
    const top = fs.mkdtempSync(path.join(os.tmpdir(), 'new-behaviour-'));
    fs.mkdirSync(path.dirname(path.join(top, file)), { recursive: true });
    fs.writeFileSync(path.join(top, file), after);
    const [was, now] = [before.split('\n'), after.split('\n')];
    const diff: PlanDiff = { base: '', files: [file], removed: { [file]: was.filter(l => !now.includes(l)) }, added: now.map((text, i) => ({ file, line: i + 1, text })).filter(at => !was.includes(at.text)) };
    return newBehaviour(top, diff);
}
const kinds = (signals: ReturnType<typeof changed>) => signals.map(s => `${s.line} ${s.kind}`);

const JOB = `export async function run(queue: Queue) {
    const jobs = await queue.next(50);
    for (const job of jobs) await send(job);
}
`;

describe('new behaviour in a script', () => {
    it('names a rule put into a function that worked before', () => {
        const [rule, ...others] = changed('src/job.ts', JOB, JOB.replace('    const jobs', '    if (queue.isBusy()) return;\n    const jobs'));
        expect(rule).toMatchObject({ file: 'src/job.ts', line: 2, kind: 'early return', within: 'run', code: 'if (queue.isBusy()) return;' });
        expect(others).toEqual([]);
    });

    it('counts a constant with the condition that uses it, and what is inside a block with the block', () => {
        const after = `const MAX_JOBS = 20;\n${JOB.replace('    for', '    if (jobs.length > MAX_JOBS) {\n        const delay = 500;\n        await wait(delay);\n    }\n    for')}`;
        const signals = changed('src/job.ts', JOB, after);
        expect(kinds(signals)).toEqual(['4 condition']);
        expect(signals[0].also).toEqual(['const delay = 500;', 'const MAX_JOBS = 20;']);
    });

    it('sees a new filter, a default, a flag, a timeout and a widened condition', () => {
        const before = 'function list(items: Item[], size: number) {\n    if (size) trim();\n    return items;\n}\n';
        const after = "function list(items: Item[], size = 10) {\n    if (size && !paused) trim();\n    const on = process.env.LIST_ON;\n    const signal = AbortSignal.timeout(5000);\n    return items.filter(item => !item.hidden);\n}\n";
        expect(kinds(changed('src/list.ts', before, after))).toEqual(['1 default', '2 condition', '3 flag', '4 limit', '5 filter']);
    });

    it('a new exported function is one behaviour; a private one counts only when it decides something', () => {
        const pub = 'export function due(job: Job) {\n    if (!job.at) return false;\n    return job.at < now();\n}\n';
        expect(kinds(changed('src/due.ts', '', pub))).toEqual(['1 public function']);
        expect(kinds(changed('src/due.ts', '', 'function name(job: Job) {\n    return job.name.trim();\n}\n'))).toEqual([]);
        expect(kinds(changed('src/due.ts', '', pub.replace('export ', '')))).toEqual(['1 early return']);
    });

    it('a file the change made is one behaviour, and naming any part of it accounts for all of it', () => {
        const signals = changed('src/due.ts', '', 'export function due(job: Job) {\n    return job.at < now();\n}\nexport function late(job: Job) {\n    if (due(job)) return true;\n    return false;\n}\n');
        expect(signals).toMatchObject([{ line: 1, kind: 'public function' }]);
        expect(unlisted(signals, [{ where: [{ file: 'src/due.ts', code: 'export function late(job: Job) {' }] }])).toEqual([]);
    });

    it('code that moved, was renamed or only keeps types straight is not new', () => {
        const before = 'function a(job: Job) {\n    if (job.done) return;\n    save(job);\n}\n';
        expect(changed('src/a.ts', before, before.replace(/job\b/g, 'task').replace('Job', 'Task'))).toEqual([]);
        expect(changed('src/a.ts', 'export function a(x: number) {\n    return x;\n}\n', 'export function b(x: number) {\n    return x;\n}\n')).toEqual([]);
        expect(changed('src/a.ts', before, 'function check(job: Job) {\n        if (job.done) return;\n}\nfunction a(job: Job) {\n    check(job);\n    save(job);\n}\n')).toEqual([]);
        expect(changed('src/a.ts', before, before.replace('save(job)', "save(job, job.name ?? '', job.tags ?? [])"))).toEqual([]);
    });

    it('a skip written as a choice of nothing is one; an old condition with a part taken out is not', () => {
        const before = 'function a(q: Q) {\n    if (q.on && q.ready) go(q);\n    const jobs = q.next();\n}\n';
        expect(kinds(changed('src/a.ts', before, before.replace('q.next()', 'q.busy ? [] : q.next()')))).toEqual(['3 condition']);
        expect(changed('src/a.ts', before, before.replace('q.on && ', '').replace('q.ready', 'q.on && (q.ready)'))).toEqual([]);
        expect(changed('src/a.ts', before, before.replace('if (q.on && q.ready)', 'const open = q.on && q.ready;\n    if (open)'))).toEqual([]);
        expect(changed('src/a.ts', before.replace('q.on && q.ready', 'q.jobs.length === 0'), before.replace('q.on && q.ready', '!q.jobs.length'))).toEqual([]);
        expect(changed('src/a.ts', before.replace('q.on &&', 'q.on && q.old &&'), before)).toEqual([]);
        expect(kinds(changed('src/a.ts', before, before.replace('q.ready', 'q.ready && !q.busy')))).toEqual(['2 condition']);
    });

    it('a log line, an empty default and a flag that is off are not behaviour', () => {
        const before = 'function a(q: Q) {\n    go(q);\n}\n';
        expect(changed('src/a.ts', before, "function a(q: Q, tags: string[] = [], dry = false) {\n    if (q.slow) console.log('slow');\n    go(q);\n}\n")).toEqual([]);
    });

    it('a condition on something else is new even when it looks like the old one', () => {
        const before = 'function a(q: Q) {\n    if (q.done) return;\n    log(q.done);\n}\n';
        expect(kinds(changed('src/a.ts', before, before.replace('if (q.done)', 'if (q.busy)')))).toEqual(['2 early return']);
    });

    it('reads no tests, types, config or generated files', () => {
        for (const file of ['src/a.test.ts', 'src/a.d.ts', 'vite.config.ts', 'src/a.gen.ts', 'src/a.stories.tsx']) expect(changed(file, '', 'export function a() { if (x) return; }\n'), file).toEqual([]);
    });
});

describe('new behaviour in Python', () => {
    const before = 'def run(queue):\n    jobs = queue.next(50)\n    for job in jobs:\n        send(job)\n';

    it('names a rule put into a function, with its constant', () => {
        const after = 'MAX_BUSY = 3\n\n\ndef run(queue):\n    if queue.busy() > MAX_BUSY:\n        return\n    jobs = queue.next(50)\n    for job in jobs:\n        send(job)\n';
        const signals = changed('app/job.py', before, after);
        expect(signals).toMatchObject([{ line: 5, kind: 'early return', within: 'run', also: ['MAX_BUSY = 3'] }]);
    });

    it('a new public function is one behaviour, a new default another', () => {
        const after = `${before.replace('(queue)', '(queue, size=20)')}\n\ndef retry(job, times=3):\n    if times < 1:\n        raise ValueError\n    return job\n\n\ndef _name(job):\n    return job.name\n`;
        expect(kinds(changed('app/job.py', before, after))).toEqual(['1 default', '7 public function']);
        expect(changed('app/job.py', 'def name(job):\n    return job["name"]\n', 'def title(job):\n    return job["name"]\n')).toEqual([]);
    });
});

describe('what the list accounts for', () => {
    it('a listed line covers its place, and nothing else in the file', () => {
        const after = JOB.replace('    const jobs', '    if (queue.isBusy()) return;\n    const jobs').replace('await send(job)', '{\n        if (job.failed > 3) continue;\n        await send(job);\n    }');
        const signals = changed('src/job.ts', JOB, after);
        const left = unlisted(signals, [{ where: [{ file: 'src/job.ts', code: 'if (job.failed > 3) continue;' }] }]);
        expect(left.map(s => s.code)).toEqual(['if (queue.isBusy()) return;']);
    });
});
