/** Rows a change feeds into a write in what a reached file calls: through helpers, barrels and require(). Never silent. */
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
/** What the check says about a file: its findings and its writes not judged. */
const said = async (changed: string, on = changed) => {
    const report = await new GateRunner(ConfigSchema.parse({ version: 1 })).run(repo, [changed]);
    return [
        ...report.failures.filter(f => f.id === 'write-contract' && f.files?.includes(on)).map(f => `finding: ${f.details}`),
        ...(report.unjudged?.['write-contract'] ?? []).filter(u => u.file === on).map(u => `${u.reason}: ${u.note ?? ''}`),
    ];
};
const BUILD = 'export function buildEvent(input: { id: string; meta?: object }) {\n  return { id: input.id, amount: 1, ...(input.meta ? { metadata: input.meta } : {}) };\n}\n';
const PERSIST = "import { client } from './client';\nexport const persist = (rows: object[]) => client.from('ledger_event').insert(rows);\n";
const SYNC = (from: string) => `import { buildEvent } from './build';\nimport { save } from '${from}';\nexport const sync = (xs: { id: string; meta?: object }[]) => save(xs.map(buildEvent));\n`;

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'write-contract-callees-'));
    write('supabase/migrations/20260101000000_billing.sql', "create table ledger_event (id uuid primary key, amount numeric not null, metadata jsonb not null default '{}'::jsonb);\n");
    write('src/client.ts', "import { createClient } from '@supabase/supabase-js';\nexport const client = createClient('https://example.supabase.co', 'anon');\n");
    write('src/build.ts', BUILD);
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('a write in what a reached file calls', () => {
    it('through a helper that calls it, is judged on the change', async () => {
        write('src/persist.ts', PERSIST);
        write('src/helper.ts', "import { persist } from './persist';\nexport const save = (rows: object[]) => persist(rows);\n");
        write('src/sync.ts', SYNC('./helper'));
        expect(await said('src/build.ts')).not.toEqual([]);
    });

    it('through a barrel that re-exports it, is said on the change', async () => {
        write('src/db/client.ts', fs.readFileSync(path.join(repo, 'src/client.ts'), 'utf8'));
        write('src/db/persist.ts', PERSIST);
        write('src/db/index.ts', "export { persist as save } from './persist';\n");
        write('src/sync.ts', SYNC('./db'));
        expect(await said('src/build.ts')).not.toEqual([]);
    });

    it('through a helper that loads it with require(), is said on the change', async () => {
        write('src/persist.ts', PERSIST);
        write('src/helper.js', "const { persist } = require('./persist');\nexports.save = (rows) => persist(rows);\n");
        write('src/sync.ts', SYNC('./helper'));
        expect(await said('src/build.ts')).not.toEqual([]);
    });

    it('edited itself, with its callers behind a barrel, is said on the edit', async () => {
        write('src/db/client.ts', fs.readFileSync(path.join(repo, 'src/client.ts'), 'utf8'));
        write('src/db/persist.ts', PERSIST);
        write('src/db/index.ts', "export { persist as save } from './persist';\n");
        write('src/sync.ts', SYNC('./db'));
        expect(await said('src/db/persist.ts')).not.toEqual([]);
    });
});
