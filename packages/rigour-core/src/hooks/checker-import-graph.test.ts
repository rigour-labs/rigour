/**
 * The edit hook's import graph: read from git once and kept on disk, never from tests, and never kept or read as
 * empty when git cannot give it; and what it follows from an edit (only what can carry rows, within one budget).
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import yaml from 'yaml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let repo: string;
let shims: string | undefined;
const PATH = process.env.PATH;
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
const commit = (files: Record<string, string>) => {
    write('rigour.yml', yaml.stringify({ version: 1 }));
    for (const [rel, body] of Object.entries(files)) write(rel, body);
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-qm', 'init');
};
/** A fresh hook process: its own module state, as each hook call is. */
const hook = async (file: string) => {
    vi.resetModules();
    const { runHookChecker } = await import('./checker.js');
    return runHookChecker({ cwd: repo, files: [file] });
};
/** Puts a `git` first on PATH that runs `script` (sh) for `git grep`, and the real git otherwise; `$LOG` records each grep. */
const shimGrep = (script: string) => {
    shims = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-git-shim-'));
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    fs.writeFileSync(path.join(shims, 'git'), `#!/bin/sh\nif [ "$1" = grep ]; then echo grep >> "${shims}/log"; ${script}; fi\nexec "${real}" "$@"\n`, { mode: 0o755 });
    process.env.PATH = `${shims}${path.delimiter}${PATH}`;
    // A new executable's first run can be slow (the system checks it); run it once so the hook's budget is not spent on that.
    execFileSync('git', ['--version']);
};
const greps = () => (fs.existsSync(path.join(shims!, 'log')) ? fs.readFileSync(path.join(shims!, 'log'), 'utf8').split('\n').filter(Boolean).length : 0);

const MIGRATION = "create schema billing;\ncreate table billing.ledger_event (id uuid primary key, amount numeric not null, metadata jsonb not null default '{}'::jsonb);\n";
const CLIENT = "import { createClient } from '@supabase/supabase-js';\nexport const client = createClient('https://example.supabase.co', 'anon', { db: { schema: 'billing' } });\n";
const FIELD: Record<string, string> = {
    'supabase/migrations/20260101000000_billing.sql': MIGRATION,
    'src/client.ts': CLIENT,
    'src/build.ts': 'export function buildEvent(input: { id: string; meta?: object }) {\n  return { id: input.id, amount: 1, metadata: input.meta ?? {} };\n}\n',
    'src/store.ts': "import { client } from './client';\nexport async function upsertChunk(rows: object[]) {\n  await client.from('ledger_event').upsert(rows, { onConflict: 'id' });\n}\n",
    'src/sync.ts': "import { buildEvent } from './build';\nimport { upsertChunk } from './store';\nexport const sync = (xs: { id: string; meta?: object }[]) => upsertChunk(xs.map(buildEvent));\n",
};
const OPTIONAL = FIELD['src/build.ts'].replace('metadata: input.meta ?? {}', '...(input.meta ? { metadata: input.meta } : {})');

beforeEach(() => { repo = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-import-graph-')); });
afterEach(() => {
    process.env.PATH = PATH;
    if (shims) fs.rmSync(shims, { recursive: true, force: true });
    shims = undefined;
    fs.rmSync(repo, { recursive: true, force: true });
});

describe.skipIf(process.platform === 'win32')('the import graph the edit hook reads', () => {
    it('is read from git once, by the first edit, and kept on disk for later ones', async () => {
        commit(FIELD);
        shimGrep('sleep 1');
        write('src/build.ts', OPTIONAL);
        const first = await hook('src/build.ts');
        expect(first.info).toEqual([expect.stringContaining('beyond 2 imports or 20 files')]);
        expect(fs.existsSync(path.join(repo, '.rigour', 'import-graph.json'))).toBe(true);
        const started = Date.now();
        const later = await hook('src/build.ts');
        expect(Date.now() - started).toBeLessThan(900);
        expect(later.notes).toEqual([expect.objectContaining({ file: 'src/build.ts', line: 2, message: expect.stringContaining('(the upsert at `src/store.ts:3`)') })]);
        expect(greps()).toBe(1);
    });

    it('reads a file changed since the graph was kept again, never the old imports', async () => {
        commit({ ...FIELD, 'src/sync.ts': 'export const sync = 1;\n' });
        await hook('src/build.ts');
        write('src/sync.ts', FIELD['src/sync.ts']);
        write('src/build.ts', OPTIONAL);
        expect((await hook('src/build.ts')).notes).toEqual([expect.objectContaining({ message: expect.stringContaining('(the upsert at `src/store.ts:3`)') })]);
    });

    it('runs git grep once per edit, for the file as edited and as committed', async () => {
        const store = "import { client } from './client';\nexport const save = (rows: object[]) => client.from('ledger_event').insert(rows);\n";
        commit({ ...FIELD, 'src/store.ts': store, 'src/sync.ts': "import { save } from './store';\nexport const run = () => save([{ id: 'a', amount: 1 }]);\n" });
        shimGrep('sleep 1');
        write('src/store.ts', store.replace('insert(rows)', "insert(rows, { count: 'exact' })"));
        await hook('src/store.ts');
        expect(greps()).toBe(1);
    });

    it('is a limit, never an empty graph, when git grep fails, and is not kept', async () => {
        commit(FIELD);
        shimGrep('exit 128');
        write('src/build.ts', OPTIONAL);
        expect((await hook('src/build.ts')).info).toEqual(['write contract: 1 write not judged: importers not searched: git could not list the imports']);
        expect(fs.existsSync(path.join(repo, '.rigour', 'import-graph.json'))).toBe(false);
    });

    it('leaves out tests, as `rigour check` does: a test calling a write with odd rows is not one of its callers', async () => {
        commit({
            'supabase/migrations/20260101000000_billing.sql': MIGRATION,
            'src/client.ts': CLIENT,
            'src/save.ts': "import { client } from './client';\nexport async function save(rows: object[]) {\n  await client.from('ledger_event').insert(rows);\n}\n",
            'src/run.ts': "import { save } from './save';\nexport const run = () => save([{ id: 'a', amount: 1 }]);\n",
            'src/save.test.ts': "import { save } from './save';\nsave([{ id: 'only' }]);\n",
        });
        write('src/save.ts', fs.readFileSync(path.join(repo, 'src/save.ts'), 'utf8').replace('insert(rows)', "insert(rows, { count: 'exact' })"));
        const result = await hook('src/save.ts');
        expect(result.notes).toBeUndefined();
        expect(result.info).toBeUndefined();
    });

    it('says callers loaded with require() are not followed, never judging on the callers it found', async () => {
        commit({
            'supabase/migrations/20260101000000_billing.sql': MIGRATION,
            'src/client.ts': CLIENT,
            'src/save.ts': "import { client } from './client';\nexport async function save(rows: object[]) {\n  await client.from('ledger_event').insert(rows);\n}\n",
            'src/run.ts': "import { save } from './save';\nexport const run = () => save([{ id: 'a', amount: 1 }]);\n",
            'src/legacy.js': "const { save } = require('./save');\nsave([{ id: 'b' }]);\n",
        });
        write('src/save.ts', fs.readFileSync(path.join(repo, 'src/save.ts'), 'utf8').replace('insert(rows)', "insert(rows, { count: 'exact' })"));
        expect((await hook('src/save.ts')).info).toEqual(['write contract: 1 write not judged: callers through require() or import() not followed']);
    });
});

describe.skipIf(process.platform === 'win32')('what an edit to a widely imported module follows', () => {
    const WIDE = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`src/w${String(i).padStart(2, '0')}.ts`,
        `import { client } from './client';\nimport { tidy } from './util';\nexport const w${i} = () => client.from('ledger_event').insert({ id: tidy('${i}'), amount: 1 });\n`]));
    const UTIL = "export type Label = { text: string };\nexport const tidy = (s: string) => s.trim();\n";

    it('is not judged past the bound when the edit changes an export the writes use', async () => {
        commit({ 'supabase/migrations/20260101000000_billing.sql': MIGRATION, 'src/client.ts': CLIENT, 'src/util.ts': UTIL, ...WIDE });
        write('src/util.ts', UTIL.replace('s.trim()', 's.trim().toLowerCase()'));
        expect((await hook('src/util.ts')).info).toEqual([expect.stringContaining('beyond 2 imports or 20 files')]);
    });

    it('says nothing when the edit changes only a type, or the file exports nothing that runs', async () => {
        commit({ 'supabase/migrations/20260101000000_billing.sql': MIGRATION, 'src/client.ts': CLIENT, 'src/util.ts': UTIL, ...WIDE });
        write('src/util.ts', UTIL.replace('text: string', 'text: string; lang?: string'));
        expect((await hook('src/util.ts')).info).toBeUndefined();
    });
});
