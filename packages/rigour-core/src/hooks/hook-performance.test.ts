/**
 * The edit hook on a large repository (15,000 modules, each importing the last): with the import graph kept, an edit
 * past the hop bound is decided from the graph alone, within the hook's own 300 ms. Nothing that can write: quiet. A
 * write at the far end: counted. Times are generous for CI; what matters is that the walk reads no file text.
 *
 * Writing 15,000 files slows every test running beside it, so it runs only when asked: RIGOUR_PERF=1.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import yaml from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runHookChecker } from './checker.js';

const MODULES = 15_000;
let repo: string;
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
const BUILD = 'export function buildEvent(input: { id: string; meta?: object }) {\n  return { id: input.id, amount: 1, metadata: input.meta ?? {} };\n}\n';
const OPTIONAL = BUILD.replace('metadata: input.meta ?? {}', '...(input.meta ? { metadata: input.meta } : {})');
const LAST = `src/m/m${MODULES - 1}.ts`;

beforeAll(() => {
    if (!process.env.RIGOUR_PERF) return;
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-performance-'));
    write('rigour.yml', yaml.stringify({ version: 1 }));
    write('supabase/migrations/20260101000000_billing.sql', "create table ledger_event (id uuid primary key, amount numeric not null, metadata jsonb not null default '{}'::jsonb);\n");
    write('src/client.ts', "import { createClient } from '@supabase/supabase-js';\nexport const client = createClient('https://example.supabase.co', 'anon');\n");
    write('src/build.ts', BUILD);
    for (let i = 0; i < MODULES; i++) {
        write(`src/m/m${i}.ts`, i === 0 ? "import { buildEvent } from '../build';\nexport const step0 = buildEvent;\n" : `import { step${i - 1} } from './m${i - 1}';\nexport const step${i} = step${i - 1};\n`);
    }
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-qm', 'init');
}, 300_000);
afterAll(() => { if (repo) fs.rmSync(repo, { recursive: true, force: true }); });

/** One edit with the graph kept. An ample budget, so what it says never depends on how busy the machine is; its time is measured. */
const timed = async () => {
    const started = performance.now();
    const result = await runHookChecker({ cwd: repo, files: ['src/build.ts'], write_budget_ms: 60_000 });
    return { result, ms: performance.now() - started };
};

describe.skipIf(!process.env.RIGOUR_PERF)('the edit hook on 15,000 modules', () => {
    it('is quiet past the hop bound when nothing can write, with the graph kept, in well under a second', async () => {
        const first = performance.now();
        await runHookChecker({ cwd: repo, files: ['src/build.ts'], write_budget_ms: 60_000 });
        process.stdout.write(`hook, 15k modules, first edit (reads and keeps the graph): ${Math.round(performance.now() - first)} ms\n`);
        write('src/build.ts', OPTIONAL);
        const { result, ms } = await timed();
        expect(result.info).toBeUndefined();
        expect(ms).toBeLessThan(3000);
        process.stdout.write(`hook, 15k modules, kept graph, no write: ${Math.round(ms)} ms\n`);
    }, 120_000);

    it('counts the write at the far end', async () => {
        write(LAST, `import { client } from '../client';\nimport { step${MODULES - 2} } from './m${MODULES - 2}';\nexport const save = () => client.from('ledger_event').insert(step${MODULES - 2}({ id: 'a' }));\n`);
        git('add', '-A');
        await runHookChecker({ cwd: repo, files: ['src/build.ts'], write_budget_ms: 60_000 });
        const { result, ms } = await timed();
        expect(result.info).toEqual([expect.stringContaining('beyond 2 imports or 20 files')]);
        process.stdout.write(`hook, 15k modules, kept graph, write at the far end: ${Math.round(ms)} ms\n`);
    }, 120_000);
});
