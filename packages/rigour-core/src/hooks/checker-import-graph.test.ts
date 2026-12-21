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
import { localStateDir } from '../utils/local-state.js';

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
/**
 * A fresh hook process: its own module state, as each hook call is. The time budget is given, so what a test sees never
 * depends on how busy the machine is: ample by default, and short only where a test makes git slower than it for sure.
 */
const hook = async (file: string, budget = 60_000, cwd = repo) => {
    vi.resetModules();
    const { runHookChecker } = await import('./checker.js');
    return runHookChecker({ cwd, files: [file], write_budget_ms: budget });
};
const stored = () => JSON.parse(fs.readFileSync(path.join(localStateDir(repo), 'import-graph.json'), 'utf8'));
/** Puts a `git` first on PATH that runs `script` (sh) for the `git grep` of imports, and the real git otherwise; the log records each. */
const shimGrep = (script: string) => {
    shims = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-git-shim-'));
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    fs.writeFileSync(path.join(shims, 'git'), `#!/bin/sh\nif [ "$1" = grep ] && [ "$2" = -o ]; then echo grep >> "${shims}/log"; ${script}; fi\nexec "${real}" "$@"\n`, { mode: 0o755 });
    process.env.PATH = `${shims}${path.delimiter}${PATH}`;
    // A new executable's first run can be slow (the system checks it); run it once so the hook's budget is not spent on that.
    execFileSync('git', ['--version']);
};
/** Tests where git runs past the 4 s full-read bound take longer than vitest's default 5 s; they get 30 s. */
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
        const first = await hook('src/build.ts', 300);
        expect(first.info).toEqual(['write contract: 1 write not judged: too far to follow: past the 300 ms allowed; run `rigour check`']);
        expect(stored().files).toContain('src/build.ts');
        const later = await hook('src/build.ts');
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

    it('is a limit, never an empty graph, when git grep fails; the failure is remembered, never kept as a graph', async () => {
        commit(FIELD);
        shimGrep('exit 128');
        write('src/build.ts', OPTIONAL);
        const limit = [expect.stringMatching(/^write contract: importers not searched: git could not list the imports; tried again in \d+ s, or run `rigour check` to judge now$/)];
        expect((await hook('src/build.ts')).info).toEqual(limit);
        expect(stored()).toEqual(expect.objectContaining({ failed: 'importers not searched: git could not list the imports' }));
        expect(stored().files).toBeUndefined();
        expect((await hook('src/build.ts')).info).toEqual(limit);
        expect(greps()).toBe(1);
    });

    it('remembers a full read that ran out of time for a minute, says how to judge now, and reads again once that is up', async () => {
        commit(FIELD);
        shimGrep('if [ ! -f "$(dirname "$0")/slow-once" ]; then touch "$(dirname "$0")/slow-once"; sleep 6; fi');
        write('src/build.ts', OPTIONAL);
        const limit = [expect.stringMatching(/^write contract: importers not searched: git ran past the time allowed; tried again in (60|59) s, or run `rigour check` to judge now$/)];
        expect((await hook('src/build.ts')).info).toEqual(limit);
        expect((await hook('src/build.ts')).info).toEqual(limit);
        expect(greps()).toBe(1);
        fs.writeFileSync(path.join(localStateDir(repo), 'import-graph.json'), JSON.stringify({ ...stored(), until: Date.now() - 1 }));
        expect((await hook('src/build.ts')).notes).toEqual([expect.objectContaining({ message: expect.stringContaining('(the upsert at `src/store.ts:3`)') })]);
        expect(greps()).toBe(2);
    }, 30_000);

    it('keeps the graph through `git add`: what is staged is read again, the rest is not', async () => {
        commit(FIELD);
        shimGrep('true');
        await hook('src/build.ts');
        write('src/build.ts', OPTIONAL);
        git('add', 'src/build.ts');
        expect((await hook('src/build.ts')).notes).toEqual([expect.objectContaining({ message: expect.stringContaining('(the upsert at `src/store.ts:3`)') })]);
        expect(greps()).toBe(1);
    });

    it('remembers a graph it could not keep (an unwritable local state folder) in the user\'s state, and says so at once', async () => {
        commit(FIELD);
        shimGrep('true');
        fs.mkdirSync(localStateDir(repo), { mode: 0o555 });
        try {
            write('src/build.ts', OPTIONAL);
            expect((await hook('src/build.ts')).notes).toEqual([expect.objectContaining({ message: expect.stringContaining('(the upsert at `src/store.ts:3`)') })]);
            expect((await hook('src/build.ts')).info).toEqual([expect.stringContaining('write contract: importers not searched: the import graph could not be kept; tried again in')]);
            expect(greps()).toBe(1);
        } finally {
            fs.chmodSync(localStateDir(repo), 0o755);
        }
    });

    it('reads the changed files of a project in a subfolder of the repository', async () => {
        const inPackage = Object.fromEntries(Object.entries(FIELD).map(([file, body]) => [`pkg/${file}`, body]));
        commit(inPackage);
        await hook('src/build.ts', 60_000, path.join(repo, 'pkg'));
        write('pkg/src/build.ts', OPTIONAL);
        expect((await hook('src/build.ts', 60_000, path.join(repo, 'pkg'))).notes).toEqual([expect.objectContaining({ message: expect.stringContaining('(the upsert at `src/store.ts:3`)') })]);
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
        expect((await hook('src/util.ts')).info).toEqual(['write contract: 1 write not judged: rows from this file may reach writes beyond 20 files; run `rigour check`']);
    });

    it('says nothing when the edit changes only a type, or the file exports nothing that runs', async () => {
        commit({ 'supabase/migrations/20260101000000_billing.sql': MIGRATION, 'src/client.ts': CLIENT, 'src/util.ts': UTIL, ...WIDE });
        write('src/util.ts', UTIL.replace('text: string', 'text: string; lang?: string'));
        expect((await hook('src/util.ts')).info).toBeUndefined();
    });
});

describe.skipIf(process.platform === 'win32')('a stop is never silent', () => {
    /** The builder two imports from the write, through a module with no write of its own. */
    const CHAIN: Record<string, string> = {
        'supabase/migrations/20260101000000_billing.sql': MIGRATION,
        'src/client.ts': CLIENT,
        'src/build.ts': FIELD['src/build.ts'],
        'src/mid.ts': "import { buildEvent } from './build';\nexport const rowsOf = (xs: { id: string; meta?: object }[]) => xs.map(buildEvent);\n",
        'src/sync.ts': "import { client } from './client';\nimport { rowsOf } from './mid';\nexport const sync = (xs: { id: string; meta?: object }[]) =>\n  client.from('ledger_event').upsert(rowsOf(xs));\n",
    };
    const said = (result: { info?: string[]; notes?: unknown[] }) => [...(result.info ?? []), ...(result.notes ?? [])];

    it('reaches the write two imports away through a module with no write, given the time', async () => {
        commit(CHAIN);
        write('src/build.ts', OPTIONAL);
        expect((await hook('src/build.ts')).notes).toEqual([expect.objectContaining({ file: 'src/build.ts', message: expect.stringContaining('(the upsert at `src/sync.ts:4`)') })]);
    });

    it('counts a write not judged when the time runs out after following began, even with no write one import away', async () => {
        commit(CHAIN);
        shimGrep('sleep 1');
        write('src/build.ts', OPTIONAL);
        expect((await hook('src/build.ts', 300)).info).toEqual(['write contract: 1 write not judged: too far to follow: past the 300 ms allowed; run `rigour check`']);
    });

    const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`src/w${String(i).padStart(2, '0')}.ts`,
        `import { client } from './client';\nimport { buildEvent } from './build';\nexport const w${i} = () => client.from('ledger_event').insert(buildEvent({ id: '${i}' }));\n`]));
    /** The write `hops` imports from the builder, through modules with no write that import nothing else. */
    const chain = (hops: number) => {
        const files: Record<string, string> = { ...CHAIN };
        delete files['src/mid.ts'];
        for (let i = 1; i < hops; i++) {
            files[`src/m${i}.ts`] = i === 1 ? "import { buildEvent } from './build';\nexport const step1 = buildEvent;\n" : `import { step${i - 1} } from './m${i - 1}';\nexport const step${i} = step${i - 1};\n`;
        }
        files['src/sync.ts'] = `import { client } from './client';\nimport { step${hops - 1} } from './m${hops - 1}';\nexport const sync = () => client.from('ledger_event').insert(step${hops - 1}({ id: 'a' }));\n`;
        return files;
    };
    const BEYOND = (past: string) => `write contract: 1 write not judged: rows from this file may reach writes beyond ${past}; run \`rigour check\``;
    /** Out of time: the time allowed, which `rigour check` does not have. */
    const OUT_OF_TIME = (ms: number) => `write contract: 1 write not judged: too far to follow: past the ${ms} ms allowed; run \`rigour check\``;
    const NOT_SEARCHED = (why: string) => expect.stringMatching(new RegExp(`^write contract: importers not searched: ${why}`));
    it.each<[string, () => void, number, Record<string, string> | 'no git', unknown]>([
        ['the time budget, after the graph was read', () => shimGrep('sleep 1'), 300, CHAIN, OUT_OF_TIME(300)],
        ['the time budget, while git finds the repository', () => undefined, 1, CHAIN, OUT_OF_TIME(1)],
        ['the hop bound, at hop 3', () => undefined, 60_000, chain(3), BEYOND('2 imports')],
        ['the hop bound, at hop 4', () => undefined, 60_000, chain(4), BEYOND('2 imports')],
        ['the hop bound, at hop 5', () => undefined, 60_000, chain(5), BEYOND('2 imports')],
        ['the file bound', () => undefined, 60_000, { ...CHAIN, ...many }, BEYOND('20 files')],
        ['git failing', () => shimGrep('exit 128'), 60_000, CHAIN, NOT_SEARCHED('git could not list the imports')],
        ['git out of time', () => shimGrep('sleep 6'), 60_000, CHAIN, NOT_SEARCHED('git ran past the time allowed')],
        ['no git repository', () => undefined, 60_000, 'no git', NOT_SEARCHED('not a git repository')],
    ])('says why when an edit to a carrier stops at %s', async (_, setup, budget, files, said) => {
        if (files === 'no git') for (const [rel, body] of Object.entries({ 'rigour.yml': yaml.stringify({ version: 1 }), ...CHAIN })) write(rel, body);
        else commit(files);
        setup();
        write('src/build.ts', OPTIONAL);
        expect((await hook('src/build.ts', budget)).info).toEqual([said]);
    }, 30_000);

    /** `chain(hops)` with the write at its end replaced by `tail` (no write, or text the prefilter takes for one). */
    const quiet = (hops: number, tail: string) => ({ ...chain(hops), 'src/sync.ts': `import { step${hops - 1} } from './m${hops - 1}';\nexport const sync = () => step${hops - 1}({ id: 'a' });\n${tail}` });
    it.each([4, 5])('says nothing past the hop bound when nothing beyond can write (a chain of %i)', async hops => {
        commit(quiet(hops, ''));
        write('src/build.ts', OPTIONAL);
        const result = await hook('src/build.ts');
        expect(result.info).toBeUndefined();
        expect(result.notes).toBeUndefined();
    });

    it('still counts past the bound when text beyond looks like a write it would not judge (over-approximating is fine)', async () => {
        commit(quiet(4, "export const sql = 'INSERT INTO audit_log VALUES (1)';\n"));
        write('src/build.ts', OPTIONAL);
        expect((await hook('src/build.ts')).info).toEqual([BEYOND('2 imports')]);
    });

    it('says why at once when a failed read is remembered', async () => {
        commit(CHAIN);
        shimGrep('sleep 6');
        write('src/build.ts', OPTIONAL);
        await hook('src/build.ts');
        expect((await hook('src/build.ts')).info).toEqual([NOT_SEARCHED('git ran past the time allowed')]);
        expect(greps()).toBe(1);
    }, 30_000);

    it('distrusts a kept graph that leaves out the edited file, and reads it again', async () => {
        commit(FIELD);
        await hook('src/build.ts');
        const record = stored();
        fs.writeFileSync(path.join(localStateDir(repo), 'import-graph.json'), JSON.stringify({ ...record, files: record.files.filter((f: string) => f !== 'src/build.ts'), imports: [] }));
        write('src/build.ts', OPTIONAL);
        expect((await hook('src/build.ts')).notes).toEqual([expect.objectContaining({ message: expect.stringContaining('(the upsert at `src/store.ts:3`)') })]);
    });
});

describe.skipIf(process.platform === 'win32')('a write in what a reached file calls, at the edit', () => {
    const PERSIST = "import { client } from './client';\nexport const persist = (rows: object[]) => client.from('ledger_event').insert(rows);\n";
    const SYNC = (from: string) => `import { buildEvent } from './build';\nimport { save } from '${from}';\nexport const sync = (xs: { id: string; meta?: object }[]) => save(xs.map(buildEvent));\n`;
    const base = { 'supabase/migrations/20260101000000_billing.sql': MIGRATION, 'src/client.ts': CLIENT, 'src/build.ts': FIELD['src/build.ts'] };
    const said = (result: { info?: string[]; notes?: { message: string }[] }) => [...(result.info ?? []), ...(result.notes ?? []).map(note => note.message)];
    const DB = { 'src/db/client.ts': CLIENT, 'src/db/persist.ts': PERSIST, 'src/db/index.ts': "export { persist as save } from './persist';\n", 'src/sync.ts': SYNC('./db') };

    it.each<[string, Record<string, string>]>([
        ['a helper that calls it', { 'src/persist.ts': PERSIST, 'src/helper.ts': "import { persist } from './persist';\nexport const save = (rows: object[]) => persist(rows);\n", 'src/sync.ts': SYNC('./helper') }],
        ['a barrel that re-exports it', DB],
        ['a helper that loads it with require()', { 'src/persist.ts': PERSIST, 'src/helper.js': "const { persist } = require('./persist');\nexports.save = (rows) => persist(rows);\n", 'src/sync.ts': SYNC('./helper') }],
    ])('is said on an edit to the builder, through %s', async (_, files) => {
        commit({ ...base, ...files });
        write('src/build.ts', OPTIONAL);
        expect(said(await hook('src/build.ts'))).not.toEqual([]);
    });

    it('is said on an edit to the write itself, its callers behind a barrel', async () => {
        commit({ ...base, ...DB });
        write('src/db/persist.ts', PERSIST.replace('insert(rows)', "insert(rows, { count: 'exact' })"));
        expect(said(await hook('src/db/persist.ts'))).toEqual([expect.stringContaining('callers through a re-export not followed')]);
    });

    it('follows a dynamic import written as a template literal with no substitution', async () => {
        commit({ ...base, 'src/persist.ts': PERSIST, 'src/sync.ts': "import { buildEvent } from './build';\nexport const sync = async (xs: { id: string; meta?: object }[]) => (await import(`./persist`)).persist(xs.map(buildEvent));\n" });
        write('src/persist.ts', PERSIST.replace('insert(rows)', "insert(rows, { count: 'exact' })"));
        expect(said(await hook('src/persist.ts'))).toEqual([expect.stringContaining('callers through require() or import() not followed')]);
    });
});
