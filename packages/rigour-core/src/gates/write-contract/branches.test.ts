/** Row shapes the review of the flow found misread: keys set in every branch, single-row variants, filters, `k: undefined`, domain columns. */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GateRunner } from '../runner.js';
import { ConfigSchema } from '../../types/index.js';

let repo: string;
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const check = async () => {
    const report = await new GateRunner(ConfigSchema.parse({ version: 1 })).run(repo, ['src/**/*.ts']);
    return { details: report.failures.filter(f => f.id === 'write-contract').map(f => f.details), unjudged: (report.unjudged?.['write-contract'] ?? []).map(u => u.reason) };
};
const LEDGER = `create table acme_ledger (
  id uuid primary key,
  account_id uuid not null,
  amount numeric not null,
  metadata jsonb not null default '{}'::jsonb
);
`;
const file = (body: string) => `import { createClient } from '@supabase/supabase-js';
const supabase = createClient('https://example.supabase.co', 'anon');
type In = { id: string; meta?: object; kind?: string };
${body}`;
const builder = (body: string) => file(`function build(x: In) {
  const row = { id: x.id, account_id: 'a', amount: 1 };
${body}
  return row;
}
export const save = (xs: In[]) => supabase.from('acme_ledger').upsert(xs.map(build));
`);

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'write-contract-branches-'));
    write('supabase/migrations/20260101000000_ledger.sql', LEDGER);
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('a key set on every branch is always set', () => {
    it.each([
        ['a braced if/else', '  if (x.meta) {\n    row.metadata = x.meta;\n  } else {\n    row.metadata = {};\n  }'],
        ['an unbraced if/else', '  if (x.meta) row.metadata = x.meta;\n  else row.metadata = {};'],
        ['an else-if chain ending in else', "  if (x.kind === 'a') row.metadata = { a: 1 };\n  else if (x.kind === 'b') { row.metadata = { b: 1 }; }\n  else row.metadata = {};"],
        ['a switch with a default', "  switch (x.kind) {\n    case 'a':\n    case 'b':\n      row.metadata = { k: 1 };\n      break;\n    default:\n      row.metadata = {};\n  }"],
    ])('is clean for %s', async (_, body) => {
        write('src/save.ts', builder(body));
        expect(await check()).toEqual({ details: [], unjudged: [] });
    });

    it.each([
        ['an if with no else', '  if (x.meta) row.metadata = x.meta;'],
        ['an else-if chain with no else', "  if (x.kind === 'a') row.metadata = {};\n  else if (x.kind === 'b') row.metadata = {};"],
        ['a switch with no default', "  switch (x.kind) {\n    case 'a':\n      row.metadata = {};\n  }"],
    ])('still flags %s', async (_, body) => {
        write('src/save.ts', builder(body));
        expect((await check()).details).toEqual([expect.stringContaining("don't all set `metadata`")]);
    });
});

describe('the shapes of one row and of filtered rows', () => {
    it('judges each variant of a single row: one that leaves out a required column is rejected', async () => {
        write('src/save.ts', file(`export const save = (x: { id: string; a?: string }) =>
  supabase.from('acme_ledger').insert({ id: x.id, amount: 1, ...(x.a ? { account_id: x.a } : {}) });
`));
        expect((await check()).details).toEqual([expect.stringContaining('can leave out column `account_id`')]);
    });

    it('does not judge rows after a filter that tests a key only some of them set, and keeps the shape after one that does not', async () => {
        const rows = "xs.map(x => (x.meta ? { id: x.id, account_id: 'a', amount: 1, metadata: x.meta } : { id: x.id, account_id: 'a', amount: 1 }))";
        write('src/save.ts', file(`export const tested = (xs: In[]) => supabase.from('acme_ledger').upsert(${rows}.filter(row => 'metadata' in row));
export const other = (xs: In[]) => supabase.from('acme_ledger').upsert(${rows}.filter(row => row.amount > 0));
`));
        expect(await check()).toEqual({ details: [expect.stringContaining("don't all set `metadata`")], unjudged: ['shape'] });
    });

    it('reads `cond ? { k: undefined } : {}` as a key only some rows send', async () => {
        write('src/save.ts', file(`export const save = (xs: In[]) => supabase.from('acme_ledger').upsert(xs.map(x => ({ id: x.id, account_id: 'a', amount: 1, ...(x.meta ? { metadata: undefined } : {}) })));
`));
        expect((await check()).details).toEqual([expect.stringContaining("don't all set `metadata`")]);
    });

    it('says a write to a table with a domain-typed column is not judged in full', async () => {
        write('supabase/migrations/20260101000000_ledger.sql', `create domain acme_money as numeric not null;\n${LEDGER.replace('amount numeric not null', 'amount acme_money')}`);
        write('src/save.ts', file(`export const save = () => supabase.from('acme_ledger').insert({ id: '1', account_id: 'a', amount: 1 });\n`));
        expect(await check()).toEqual({ details: [], unjudged: ['type'] });
    });
});

describe('a builder narrowed by a guard', () => {
    const guarded = (guard: string) => file(`function build(i: { id: string; a?: string; b?: string }) {
  ${guard}
  return { id: i.id, amount: 1, ...(i.a ? { account_id: i.a } : {}) };
}
export const one = (i: { id: string; a?: string }) => supabase.from('acme_ledger').insert(build(i));
export const many = (xs: { id: string; a?: string }[]) => supabase.from('acme_ledger').upsert(xs.map(build));
`);

    it.each([
        ['a guard that throws', "if (!i.a) throw new Error('account required');"],
        ['a guard that returns early in a block', "if (!i.a) {\n    throw new Error('account required');\n  }"],
    ])('reads the key as always set after %s', async (_, guard) => {
        write('src/save.ts', guarded(guard));
        expect(await check()).toEqual({ details: [], unjudged: [] });
    });

    it('does not judge the row after a guard it cannot read, and never reports it', async () => {
        write('src/save.ts', guarded("if (!i.a || i.b) throw new Error('account required');"));
        expect(await check()).toEqual({ details: [], unjudged: ['shape', 'shape'] });
    });

    it('still flags the key with no guard', async () => {
        write('src/save.ts', guarded(''));
        expect((await check()).details.sort()).toEqual([expect.stringContaining("don't all set `account_id`"), expect.stringContaining('can leave out column `account_id`')]);
    });
});
