import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import yaml from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runHookChecker } from './checker.js';

let repo: string;
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const UNEVEN = `import { createClient } from '@supabase/supabase-js';
const supabase = createClient('https://example.supabase.co', 'anon');
export const sync = (orgId: string) =>
  supabase.from('acme_jobs').upsert([{ org_id: orgId, name: 'a', ran_at: 'x' }, { org_id: orgId, name: 'b' }]);
`;

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-write-contract-'));
    // The client package the fixtures import is declared, as in any project that uses it.
    write('package.json', JSON.stringify({ name: 'app', dependencies: { '@supabase/supabase-js': '^2.0.0' } }));
    write('supabase/migrations/20260101000000_jobs.sql', 'create table acme_jobs (id bigint generated always as identity primary key, org_id uuid not null, name text not null, ran_at timestamptz not null default now());');
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('the edit hook and the write contract', () => {
    it('warns about a write the database will reject, as a note that never blocks', async () => {
        write('rigour.yml', yaml.stringify({ version: 1 }));
        write('src/sync.ts', UNEVEN);
        const result = await runHookChecker({ cwd: repo, files: ['src/sync.ts'], write_budget_ms: 60_000 });
        expect(result.status).toBe('pass');
        expect(result.notes).toEqual([expect.objectContaining({ gate: 'write-contract', file: path.join('src', 'sync.ts'), line: 4, message: expect.stringContaining("don't all set `ran_at`") })]);
    });

    it('blocks it when the team opts in, and says nothing when the team turns it off', async () => {
        write('src/sync.ts', UNEVEN);
        write('rigour.yml', yaml.stringify({ version: 1, gates: { write_contract: { block: true } } }));
        const blocked = await runHookChecker({ cwd: repo, files: ['src/sync.ts'], write_budget_ms: 60_000 });
        expect(blocked.status).toBe('fail');
        expect(blocked.failures.map(f => f.gate)).toEqual(['write-contract']);
        write('rigour.yml', yaml.stringify({ version: 1, gates: { write_contract: { enabled: false } } }));
        const off = await runHookChecker({ cwd: repo, files: ['src/sync.ts'], write_budget_ms: 60_000 });
        expect(off.failures).toEqual([]);
        expect(off.notes).toBeUndefined();
    });

    it('says in one line when it saw a write it could not judge, never as a block', async () => {
        write('rigour.yml', yaml.stringify({ version: 1 }));
        write('src/save.ts', "import type { SupabaseClient } from '@supabase/supabase-js';\nexport const save = (db: SupabaseClient, rows: object[]) => db.from('acme_jobs').insert(rows);\n");
        execFileSync('git', ['init', '-q'], { cwd: repo });
        const result = await runHookChecker({ cwd: repo, files: ['src/save.ts'], write_budget_ms: 60_000 });
        expect(result.status).toBe('pass');
        expect(result.failures).toEqual([]);
        expect(result.info).toEqual(['write contract: 1 write not judged: rows built elsewhere']);
    });

    it('says the callers were not searched outside a git repository, once for the edit', async () => {
        write('rigour.yml', yaml.stringify({ version: 1 }));
        write('src/save.ts', "import { createClient } from '@supabase/supabase-js';\nconst db = createClient('u', 'k');\nexport const save = (rows: object[]) => db.from('acme_jobs').insert(rows);\n");
        const result = await runHookChecker({ cwd: repo, files: ['src/save.ts'], write_budget_ms: 60_000 });
        expect(result.status).toBe('pass');
        expect(result.info).toEqual(['write contract: 1 write not judged: rows from this file may reach writes in importers that were not searched (not a git repository; run `rigour check` to judge now)']);
    });

    it('outside a git repository, never counts a write an edit cannot reach: says once that importers were not searched', async () => {
        write('rigour.yml', yaml.stringify({ version: 1 }));
        write('src/util.ts', 'export type Label = { text: string };\nexport const tidy = (s: string) => s.trim();\n');
        const result = await runHookChecker({ cwd: repo, files: ['src/util.ts'], write_budget_ms: 60_000 });
        expect(result.info).toEqual(['write contract: importers not searched: not a git repository']);
    });

    it('says it only for writes on lines the edit changed, and that it does not apply without migrations', async () => {
        const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
        const save = "import type { SupabaseClient } from '@supabase/supabase-js';\nexport const save = (db: SupabaseClient, rows: object[]) => db.from('acme_jobs').insert(rows);\nexport const label = 'jobs';\n";
        write('rigour.yml', yaml.stringify({ version: 1 }));
        write('src/save.ts', save);
        git('init', '-q', '-b', 'main');
        git('add', '-A');
        git('commit', '-qm', 'init');
        write('src/save.ts', save.replace("'jobs'", "'acme jobs'"));
        expect((await runHookChecker({ cwd: repo, files: ['src/save.ts'], write_budget_ms: 60_000 })).info).toBeUndefined();
        write('src/save.ts', save.replace('insert(rows)', 'insert(rows, { count: "exact" })'));
        expect((await runHookChecker({ cwd: repo, files: ['src/save.ts'], write_budget_ms: 60_000 })).info).toEqual(['write contract: 1 write not judged: rows built elsewhere']);
        fs.rmSync(path.join(repo, 'supabase'), { recursive: true });
        expect((await runHookChecker({ cwd: repo, files: ['src/save.ts'], write_budget_ms: 60_000 })).info).toEqual(['write contract: no migrations found']);
    });

    describe('beyond the edited file', () => {
        const FIELD: Record<string, string> = {
            'supabase/migrations/20260101000000_billing.sql': "create schema billing;\ncreate table billing.ledger_event (id uuid primary key, amount numeric not null, metadata jsonb not null default '{}'::jsonb);\n",
            'src/client.ts': "import { createClient } from '@supabase/supabase-js';\nexport const client = createClient('https://example.supabase.co', 'anon', { db: { schema: 'billing' } });\n",
            'src/build.ts': 'export function buildEvent(input: { id: string; meta?: object }) {\n  return { id: input.id, amount: 1, metadata: input.meta ?? {} };\n}\n',
            'src/store.ts': "import { client } from './client';\nexport async function upsertChunk(rows: object[]) {\n  await client.from('ledger_event').upsert(rows, { onConflict: 'id' });\n}\n",
            'src/sync.ts': "import { buildEvent } from './build';\nimport { upsertChunk } from './store';\nexport const sync = (xs: { id: string; meta?: object }[]) => upsertChunk(xs.map(buildEvent));\n",
        };
        const committed = () => {
            const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
            write('rigour.yml', yaml.stringify({ version: 1 }));
            for (const [rel, body] of Object.entries(FIELD)) write(rel, body);
            git('init', '-q', '-b', 'main');
            git('add', '-A');
            git('commit', '-qm', 'ledger');
        };

        it('reports an edit to the builder at the line it changed, naming the write it feeds', async () => {
            committed();
            write('src/build.ts', FIELD['src/build.ts'].replace('metadata: input.meta ?? {}', '...(input.meta ? { metadata: input.meta } : {})'));
            const result = await runHookChecker({ cwd: repo, files: ['src/build.ts'], write_budget_ms: 60_000 });
            expect(result.status).toBe('pass');
            expect(result.notes).toEqual([expect.objectContaining({ gate: 'write-contract', file: 'src/build.ts', line: 2, message: expect.stringContaining('(the upsert at `src/store.ts:3`)') })]);
        });

        it('judges an edit to the write through the callers that fill it', async () => {
            committed();
            write('src/build.ts', FIELD['src/build.ts'].replace('metadata: input.meta ?? {}', '...(input.meta ? { metadata: input.meta } : {})'));
            write('src/store.ts', FIELD['src/store.ts'].replace("{ onConflict: 'id' }", "{ onConflict: 'id', count: 'exact' }"));
            const result = await runHookChecker({ cwd: repo, files: ['src/store.ts'], write_budget_ms: 60_000 });
            expect(result.notes).toEqual([expect.objectContaining({ file: path.join('src', 'store.ts'), line: 3, message: expect.stringContaining("don't all set `metadata`") })]);
        });
    });
});
