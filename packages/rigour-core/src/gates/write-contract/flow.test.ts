import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readiness } from '../../review/readiness.js';
import { reviewChange } from '../../review/review.js';
import { runHookChecker } from '../../hooks/checker.js';
import { GateRunner } from '../runner.js';
import { ConfigSchema } from '../../types/index.js';

let repo: string;
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const check = async (patterns = ['src/**/*.ts']) => {
    const report = await new GateRunner(ConfigSchema.parse({ version: 1 })).run(repo, patterns);
    return { findings: report.failures.filter(f => f.id === 'write-contract'), unjudged: report.unjudged?.['write-contract'] ?? [] };
};

const LEDGER = `create table billing.ledger_event (
  id uuid primary key,
  account_id uuid not null,
  amount numeric not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
`;
const CLIENT = `import { createClient } from '@supabase/supabase-js';
export const client = createClient('https://example.supabase.co', 'anon', { db: { schema: 'billing' } });
`;
const BUILD = `export interface LedgerInput { id: string; accountId: string; amount: number; meta?: Record<string, unknown> }
export function buildEvent(input: LedgerInput) {
  return {
    id: input.id,
    account_id: input.accountId,
    amount: input.amount,
    ...(input.meta ? { metadata: input.meta } : {}),
  };
}
`;
const store = (options = `{ onConflict: 'id' }`) => `import { client } from './client';
export async function upsertChunk(rows: object[]) {
  const { error } = await client.from('ledger_event').upsert(rows, ${options});
  if (error) throw error;
}
`;
const SYNC = `import { buildEvent, type LedgerInput } from './build';
import { upsertChunk } from './store';

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export async function syncLedger(inputs: LedgerInput[]) {
  const rows = inputs.map(buildEvent);
  for (const group of chunk(rows, 500)) await upsertChunk(group);
}
`;
const fieldShape = (overrides: Record<string, string> = {}) => {
    const files: Record<string, string> = {
        'supabase/migrations/20260101000000_billing.sql': `create schema billing;\n${LEDGER}`,
        'src/client.ts': CLIENT, 'src/build.ts': BUILD, 'src/store.ts': store(), 'src/sync.ts': SYNC, ...overrides,
    };
    for (const [rel, body] of Object.entries(files)) write(rel, body);
};

beforeEach(() => { repo = fs.mkdtempSync(path.join(os.tmpdir(), 'write-contract-flow-')); });
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('the write contract follows rows built elsewhere (the field shape)', () => {
    it('flags an optional key in a builder, mapped, chunked and upserted in another module with a schema-bound client', async () => {
        fieldShape();
        const { findings, unjudged } = await check();
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({ files: ['src/store.ts'], line: 3, certainty: 'likely' });
        expect(findings[0].details).toContain("Rows in this upsert into `billing.ledger_event` don't all set `metadata`; supabase-js sends the key as NULL");
        expect(findings[0].hint).toContain('defaultToNull: false');
        expect(unjudged).toEqual([]);
    });

    it('is clean when every row sets the key', async () => {
        fieldShape({ 'src/build.ts': BUILD.replace('...(input.meta ? { metadata: input.meta } : {}),', 'metadata: input.meta ?? {},') });
        expect(await check()).toEqual({ findings: [], unjudged: [] });
    });

    it('is clean with defaultToNull: false, which sends the column default', async () => {
        fieldShape({ 'src/store.ts': store(`{ onConflict: 'id', defaultToNull: false }`) });
        expect(await check()).toEqual({ findings: [], unjudged: [] });
    });

    it('is silent through a transform it does not know, and counts the write as not judged', async () => {
        fieldShape({ 'src/sync.ts': SYNC.replace("import { upsertChunk } from './store';", "import { upsertChunk } from './store';\nimport { shuffle } from 'acme-utils';").replace('inputs.map(buildEvent)', 'shuffle(inputs.map(buildEvent))') });
        const { findings, unjudged } = await check();
        expect(findings).toEqual([]);
        expect(unjudged).toEqual([expect.objectContaining({ file: 'src/store.ts', line: 3, reason: 'shape' })]);
    });

    it('does not judge an unqualified table two schemas create when the client cannot be traced, and matches one schema\'s', async () => {
        write('supabase/migrations/20260101000000_billing.sql', `create schema billing;\ncreate schema archive;\n${LEDGER}${LEDGER.replace('billing.', 'archive.')}`);
        write('src/store.ts', `import type { SupabaseClient } from '@supabase/supabase-js';
export const save = (db: SupabaseClient) => db.from('ledger_event').upsert([{ id: '1', account_id: 'a', amount: 1, metadata: {} }, { id: '2', account_id: 'a', amount: 2 }]);
`);
        expect(await check()).toEqual({ findings: [], unjudged: [expect.objectContaining({ reason: 'schema' })] });
        write('supabase/migrations/20260101000000_billing.sql', `create schema billing;\n${LEDGER}`);
        expect((await check()).findings.map(f => f.details)).toEqual([expect.stringContaining('`billing.ledger_event` don\'t all set `metadata`')]);
    });

    it('does not judge a table its client\'s schema does not have', async () => {
        fieldShape({ 'src/client.ts': CLIENT.replace(", { db: { schema: 'billing' } }", '') });
        expect(await check()).toEqual({ findings: [], unjudged: [expect.objectContaining({ reason: 'table' })] });
    });
});

describe('the shapes it reads', () => {
    const one = (body: string) => `import { createClient } from '@supabase/supabase-js';
const supabase = createClient('https://example.supabase.co', 'anon').schema('billing');
${body}`;
    const flagged = async () => (await check()).findings.map(f => f.details.match(/don't all set `(\w+)`/)?.[1]);

    beforeEach(() => write('supabase/migrations/20260101000000_billing.sql', `create schema billing;\n${LEDGER}`));

    it('reads `cond && { k }`, an `if (cond) row.k = …` before the return, and `.map(x => build(x))`', async () => {
        write('src/a.ts', one(`const build = (x: { id: string; meta?: object }) => ({ id: x.id, account_id: 'a', amount: 1, ...(x.meta && { metadata: x.meta }) });
export const a = (xs: { id: string; meta?: object }[]) => supabase.from('ledger_event').upsert(xs.map(x => build(x)));
`));
        write('src/b.ts', one(`function build(x: { id: string; meta?: object }) {
  const row = { id: x.id, account_id: 'a', amount: 1 };
  if (x.meta) row.metadata = x.meta;
  return row;
}
export async function b(xs: { id: string; meta?: object }[]) {
  const rows = [];
  for (const x of xs) rows.push(build(x));
  await supabase.from('ledger_event').upsert(rows);
}
`));
        expect(await flagged()).toEqual(['metadata', 'metadata']);
    });

    it('reads lodash chunk and Object.values of a groupBy, and an unconditional assignment as always set', async () => {
        write('src/a.ts', one(`import { chunk, groupBy } from 'lodash';
const build = (x: { id: string; meta?: object }) => (x.meta ? { id: x.id, account_id: 'a', amount: 1, metadata: x.meta } : { id: x.id, account_id: 'a', amount: 1 });
export async function a(xs: { id: string; account: string; meta?: object }[]) {
  for (const group of Object.values(groupBy(xs.map(build), 'account_id'))) {
    for (const part of chunk(group, 100)) await supabase.from('ledger_event').upsert(part);
  }
}
`));
        write('src/b.ts', one(`function build(x: { id: string }) {
  const row = { id: x.id, account_id: 'a', amount: 1 };
  row.metadata = {};
  return row;
}
export const b = (xs: { id: string }[]) => supabase.from('ledger_event').upsert(xs.map(build));
`));
        expect(await flagged()).toEqual(['metadata']);
    });

    it('judges each caller\'s rows on their own: two callers that each send even rows are clean', async () => {
        write('src/a.ts', one(`async function save(rows: object[]) {
  await supabase.from('ledger_event').upsert(rows);
}
export const full = () => save([{ id: '1', account_id: 'a', amount: 1, metadata: {} }]);
export const bare = () => save([{ id: '2', account_id: 'a', amount: 2 }]);
`));
        expect(await check()).toEqual({ findings: [], unjudged: [] });
    });

    it('gives up on a value something else can change, and counts the write', async () => {
        write('src/a.ts', one(`export function a(xs: { id: string }[]) {
  const rows = xs.map(x => ({ id: x.id, account_id: 'a', amount: 1, metadata: {} }));
  rows.forEach(row => Object.assign(row, { metadata: undefined }));
  return supabase.from('ledger_event').upsert(rows);
}
`));
        expect(await check()).toEqual({ findings: [], unjudged: [expect.objectContaining({ reason: 'shape' })] });
    });

    it('stops at its bound on a builder it cannot finish following, and counts the write', async () => {
        write('src/a.ts', one(`function build(n: number): object {
  return n > 0 ? build(n - 1) : { id: 'x', account_id: 'a', amount: 1 };
}
export const a = () => supabase.from('ledger_event').upsert([build(3)]);
`));
        expect(await check()).toEqual({ findings: [], unjudged: [expect.objectContaining({ reason: 'limit' })] });
    });
});

describe('a change to the builder or the caller of a write it does not touch', () => {
    it('is reported at the line that made the key optional, naming where the write is', async () => {
        fieldShape();
        const { findings } = await check(['src/build.ts']);
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({ files: ['src/build.ts'], line: 7 });
        expect(findings[0].details).toContain("don't all set `metadata`");
        expect(findings[0].details).toContain('(the upsert at `src/store.ts:3`)');
    });

    it('is reported in a changed caller, on the lines the rows pass through', async () => {
        fieldShape();
        const { findings } = await check(['src/sync.ts']);
        expect(findings.map(f => f.files)).toEqual([['src/sync.ts']]);
        expect(findings[0].lines).toEqual(expect.arrayContaining([11, 12]));
    });

    it('reaches the review when only the builder changed', async () => {
        const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
        fieldShape({ 'src/build.ts': BUILD.replace('...(input.meta ? { metadata: input.meta } : {}),', 'metadata: input.meta ?? {},') });
        git('init', '-q', '-b', 'main');
        git('-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qam', 'init', '--allow-empty');
        git('add', '-A');
        git('-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'ledger');
        write('src/build.ts', BUILD);
        const config = ConfigSchema.parse({ version: 1, gates: { unused_exports: { enabled: false }, orphan_files: { enabled: false }, hallucinated_imports: { enabled: false } } });
        const review = await reviewChange({ cwd: repo, config });
        expect(review.advisory.map(f => [f.id, f.files, f.line])).toEqual([['write-contract', ['src/build.ts'], 7]]);
    }, 30_000);
});

/** The field shape committed, then only the builder changed (to the optional key) in the working tree. */
const builderChanged = (overrides: Record<string, string> = {}) => {
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    fieldShape({ 'src/build.ts': BUILD.replace('...(input.meta ? { metadata: input.meta } : {}),', 'metadata: input.meta ?? {},'), ...overrides });
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-qm', 'ledger');
    write('src/build.ts', BUILD);
};
const reviewed = async () => {
    const config = ConfigSchema.parse({ version: 1, gates: { unused_exports: { enabled: false }, orphan_files: { enabled: false }, hallucinated_imports: { enabled: false } } });
    const review = await reviewChange({ cwd: repo, config });
    return { review, rows: readiness({ review, reviewerAsked: false }).coverage.filter(row => row.item === 'write-contract') };
};
const LEVEL = (from: string, name: string, body: string) => `import { ${from} } from './${name}';\nexport const ${body};\n`;

// Each runs a whole review (two, for the last), on a busy machine well past vitest's default 5 s; their time is not what they test.
describe('the bounds of following a changed builder are never silent', () => {
    /** `hops` modules from the builder to the write, each passing the rows on (`pN = (xs) => p(N-1)(xs)`). */
    const chain = (hops: number) => {
        const files: Record<string, string> = { 'src/sync.ts': 'export const unused = 1;\n' };
        files['src/l1.ts'] = "import { buildEvent, type LedgerInput } from './build';\nexport const p1 = (xs: LedgerInput[]) => xs.map(buildEvent);\n";
        for (let i = 2; i < hops; i++) files[`src/l${i}.ts`] = LEVEL(`p${i - 1}`, `l${i - 1}`, `p${i} = (xs: never[]) => p${i - 1}(xs)`);
        files[`src/l${hops}.ts`] = `import { p${hops - 1} } from './l${hops - 1}';\nimport { upsertChunk } from './store';\nexport const run = (xs: never[]) => upsertChunk(p${hops - 1}(xs));\n`;
        return files;
    };

    it('judges, in a review, a write five imports away that the edit hook leaves past its bound', async () => {
        builderChanged(chain(5));
        fs.writeFileSync(path.join(repo, 'rigour.yml'), 'version: 1\n');
        const hook = await runHookChecker({ cwd: repo, files: ['src/build.ts'], write_budget_ms: 60_000 });
        expect(hook.info).toEqual(['write contract: 1 write not judged: rows from this file may reach writes beyond 2 imports or 20 files; run `rigour check`']);
        const { review } = await reviewed();
        expect(review.advisory.map(f => [f.files, f.line, f.details])).toEqual([[['src/build.ts'], 7, expect.stringContaining('(the upsert at `src/store.ts:3`)')]]);
        expect(review.report?.unjudged).toBeUndefined();
    }, 30_000);

    it('says so when the write is more imports away than a review follows, naming the bound', async () => {
        builderChanged(chain(8));
        const { review, rows } = await reviewed();
        expect(review.report?.unjudged?.['write-contract']).toEqual([expect.objectContaining({ file: 'src/build.ts', reason: 'limit', note: 'rows from this file may reach writes beyond 6 imports or 200 files' })]);
        expect(rows).toEqual([expect.objectContaining({ state: 'not verified', detail: expect.stringContaining('beyond 6 imports or 200 files') })]);
    }, 30_000);

    it('says so when more files with writes are near than it judges, and ranks files with writes so decoys without them never take a slot', async () => {
        const decoys = (withWrite: boolean) => Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`src/a${String(i).padStart(3, '0')}.ts`,
            `import { buildEvent } from './build';\nimport { client } from './client';\nexport const d${i} = buildEvent;\n${withWrite ? `export const w${i} = () => client.from('ledger_event').insert({ id: '${i}', account_id: 'a', amount: 1 });\n` : ''}`]));
        builderChanged(decoys(true));
        const { review, rows } = await reviewed();
        expect(review.report?.unjudged?.['write-contract']).toEqual([expect.objectContaining({ file: 'src/build.ts', reason: 'limit', note: expect.stringContaining('200 files') })]);
        expect(rows.map(row => row.state)).toContain('not verified');
        fs.rmSync(repo, { recursive: true, force: true });
        fs.mkdirSync(repo);
        builderChanged(decoys(false));
        expect((await reviewed()).review.advisory.map(f => [f.files, f.line])).toEqual([[['src/build.ts'], 7]]);
    }, 30_000);

    it("in rigour check, never stops at importers it could not search: it follows the repository's own files, with no git", async () => {
        fieldShape({
            'src/mid.ts': "import { buildEvent, type LedgerInput } from './build';\nexport const rowsOf = (xs: LedgerInput[]) => xs.map(buildEvent);\n",
            'src/sync.ts': "import { rowsOf } from './mid';\nimport { upsertChunk } from './store';\nexport const sync = (xs: never[]) => upsertChunk(rowsOf(xs));\n",
        });
        const { findings, unjudged } = await check(['src/build.ts']);
        expect(findings.map(f => [f.files, f.line])).toEqual([[['src/build.ts'], 7]]);
        expect(unjudged).toEqual([]);
    });

    const saidOnBuild = async () => {
        const { findings, unjudged } = await check(['src/build.ts']);
        return [...findings.filter(f => f.files?.includes('src/build.ts')).map(f => f.details), ...unjudged.filter(u => u.file === 'src/build.ts').map(u => `${u.reason}: ${u.note ?? ''}`)];
    };

    it.each([
        ['`export { buildEvent as default }`', BUILD.replace('export function buildEvent', 'function buildEvent') + 'export { buildEvent as default };\n'],
        ['`export default buildEvent`', BUILD.replace('export function buildEvent', 'function buildEvent') + 'export default buildEvent;\n'],
        ['`export default function`', BUILD.replace('export function buildEvent', 'export default function buildEvent')],
    ])('follows a default export (%s) to the importers that import it by any name', async (_, build) => {
        fieldShape({
            'src/build.ts': build,
            'src/sync.ts': SYNC.replace("import { buildEvent, type LedgerInput } from './build';", "import be from './build';\nimport type { LedgerInput } from './build';").replace('inputs.map(buildEvent)', 'inputs.map(be)'),
        });
        expect(await saidOnBuild()).not.toEqual([]);
    });

    it.each([
        ['a static method of an exported class', BUILD.replace('export function buildEvent(input: LedgerInput) {', 'export class Builders {\n  static buildEvent(input: LedgerInput) {').replace('  };\n}\n', '  };\n  }\n}\n'), 'Builders.buildEvent', 'Builders'],
        ['a destructured export', BUILD.replace('export function buildEvent', 'function make') + 'export const { buildEvent } = { buildEvent: make };\n', 'buildEvent', 'buildEvent'],
    ])('says a write it reaches but cannot judge, through %s, is not judged, with its reason', async (_, build, use, name) => {
        fieldShape({
            'src/build.ts': build,
            'src/sync.ts': SYNC.replace("import { buildEvent, type LedgerInput } from './build';", `import { ${name}, type LedgerInput } from './build';`).replace('inputs.map(buildEvent)', `inputs.map(${use})`),
        });
        expect(await saidOnBuild()).toEqual([expect.stringMatching(/^shape: rows from this file may reach the upsert at `src\/store\.ts:3`, not judged: rows built elsewhere$/)]);
    });

    it('names every write one changed line feeds in one finding', async () => {
        fieldShape({
            'src/archive.ts': store().replace('upsertChunk', 'archiveChunk'),
            'src/sync.ts': SYNC.replace("import { upsertChunk } from './store';", "import { upsertChunk } from './store';\nimport { archiveChunk } from './archive';")
                .replace('for (const group of chunk(rows, 500)) await upsertChunk(group);', 'for (const group of chunk(rows, 500)) await upsertChunk(group);\n  for (const part of chunk(inputs.map(buildEvent), 500)) await archiveChunk(part);'),
        });
        const { findings } = await check(['src/build.ts']);
        expect(findings).toHaveLength(1);
        expect(findings[0].details).toContain('(the upsert at `src/archive.ts:3`, the upsert at `src/store.ts:3`)');
    });
});
