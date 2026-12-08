/** A write the flow stops following says which of its bounds it reached, and, in the edit hook, that `rigour check` follows further. */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runHookChecker } from '../../hooks/checker.js';
import { GateRunner } from '../runner.js';
import { ConfigSchema } from '../../types/index.js';
import { beyond, CHECK_BOUNDS, EDIT_BOUNDS } from './bounds.js';

let repo: string;
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const run = () => new GateRunner(ConfigSchema.parse({ version: 1 })).run(repo, ['src/**/*.ts']);
/** What `rigour check` says of the write in `src/sync.ts` (the builders far from it are each said on their own). */
const checked = async () => ((await run()).unjudged?.['write-contract'] ?? []).filter(write => write.file === 'src/sync.ts').map(write => write.note);
const hooked = async (file: string) => {
    execFileSync('git', ['init', '-q'], { cwd: repo });
    return (await runHookChecker({ cwd: repo, files: [file], write_budget_ms: 60_000 })).info;
};

const CLIENT = `import { createClient } from '@supabase/supabase-js';
const supabase = createClient('https://example.supabase.co', 'anon');
`;
/** An upsert helper, then `calls` functions in the same file each passing the rows on to the last, the outermost building them. */
const callChain = (calls: number) => {
    const lines = [CLIENT, 'async function c0(rows: object[]) {\n  await supabase.from(\'acme_jobs\').upsert(rows);\n}'];
    for (let i = 1; i < calls; i++) lines.push(`async function c${i}(rows: object[]) {\n  await c${i - 1}(rows);\n}`);
    lines.push(`export const run = () => c${calls - 1}([{ org_id: 'o', name: 'a', ran_at: 'x' }, { org_id: 'o', name: 'b' }]);`);
    write('src/sync.ts', `${lines.join('\n')}\n`);
};
/** A row built `files` modules away, each module returning what the next one builds. */
const fileChain = (files: number) => {
    for (let i = 1; i < files; i++) write(`src/f${i}.ts`, `import { b${i + 1} } from './f${i + 1}';\nexport const b${i} = () => b${i + 1}();\n`);
    write(`src/f${files}.ts`, `export const b${files} = () => ({ org_id: 'o', name: 'a' });\n`);
    write('src/sync.ts', `${CLIENT}import { b1 } from './f1';\nexport const run = () => supabase.from('acme_jobs').insert(b1());\n`);
};

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'write-contract-bound-names-'));
    write('rigour.yml', 'version: 1\n');
    write('supabase/migrations/20260101000000_jobs.sql', 'create table acme_jobs (id bigint generated always as identity primary key, org_id uuid not null, name text not null, ran_at timestamptz not null default now());');
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

// Each runs the hook or a whole check, on a busy machine well past vitest's default 5 s; their time is not what they test.
describe('the flow names the bound it reached', () => {
    it('in the edit hook, calls deep, pointing at `rigour check`, which judges the write', async () => {
        callChain(4);
        expect(await hooked('src/sync.ts')).toEqual(['write contract: 1 write not judged: too far to follow: more than 2 calls deep; run `rigour check`']);
        expect(await checked()).toEqual([]);
        expect((await run()).failures.filter(f => f.id === 'write-contract').map(f => f.details)).toEqual([expect.stringContaining("don't all set `ran_at`")]);
    }, 30_000);

    it('in `rigour check`, calls deep, with no hint', async () => {
        callChain(6);
        expect(await checked()).toEqual(['too far to follow: more than 4 calls deep']);
    }, 30_000);

    it('files read, in the edit hook and in `rigour check`', async () => {
        fileChain(EDIT_BOUNDS.flowFiles + 1);
        expect(await hooked('src/sync.ts')).toEqual(['write contract: 1 write not judged: too far to follow: more than 12 files; run `rigour check`']);
        fs.rmSync(path.join(repo, '.git'), { recursive: true, force: true });
        fileChain(CHECK_BOUNDS.flowFiles + 1);
        expect(await checked()).toEqual(['too far to follow: more than 40 files']);
    }, 30_000);

    it('steps, the same in both, so the hook does not point at `rigour check`', async () => {
        write('src/sync.ts', `${CLIENT}function build(n: number): object {\n  return n > 0 ? build(n - 1) : { org_id: 'o', name: 'a' };\n}\nexport const run = () => supabase.from('acme_jobs').upsert([build(3)]);\n`);
        expect(await hooked('src/sync.ts')).toEqual(['write contract: 1 write not judged: too far to follow: more than 400 steps']);
        expect(await checked()).toEqual(['too far to follow: more than 400 steps']);
    }, 30_000);
});

describe('following past the edit, only the bound that was reached', () => {
    it('imports or files, never both', () => {
        expect(beyond(EDIT_BOUNDS, 'hops')).toBe('rows from this file may reach writes beyond 2 imports; run `rigour check`');
        expect(beyond(EDIT_BOUNDS, 'files')).toBe('rows from this file may reach writes beyond 20 files; run `rigour check`');
        expect(beyond(CHECK_BOUNDS, 'hops')).toBe('rows from this file may reach writes beyond 6 imports');
        expect(beyond(CHECK_BOUNDS, 'files')).toBe('rows from this file may reach writes beyond 200 files');
    });
});
