/**
 * The row flow on a large repository: a whole-repository check reads each file's imports once, parses only the files
 * that import a write's module, and shares that across every write in the run. The bounds are generous for CI; the
 * shape is what matters (the cost of the flow must not grow with every file in the repository, per write).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WriteContractGate } from './index.js';

let repo: string;
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};

const FILLER = Array.from({ length: 10 }, (_, i) => `export function helper${i}(items: { id: string }[]) {\n  return items.filter(item => item.id !== '${i}').map(item => ({ ...item, n: ${i} }));\n}`).join('\n');

/** `files` modules that import each other and mention the store. */
function largeRepository(files: number): void {
    write('supabase/migrations/20260101000000_ledger.sql', 'create table acme_ledger (id uuid primary key, kind text not null, note text not null default \'\');\n');
    write('src/client.ts', "import { createClient } from '@supabase/supabase-js';\nexport const supabase = createClient('https://example.supabase.co', 'anon');\n");
    for (let i = 0; i < files; i++) {
        write(`src/mod/m${i}.ts`, `import { helper0 } from './m${(i + 1) % files}';\n// mentions saveRows and acme_ledger, never calls them\n${FILLER}\n`);
    }
}

/** Stores `from` to `to`, each written to through a parameter its caller fills with uneven rows. */
function stores(from: number, to: number): void {
    for (let i = from; i < to; i++) {
        write(`src/store/s${i}.ts`, `import { supabase } from '../client';\nexport async function saveRows(rows: object[]) {\n  await supabase.from('acme_ledger').upsert(rows);\n}\n`);
        write(`src/store/c${i}.ts`, `import { saveRows } from './s${i}';\nexport const run = (ids: string[]) => saveRows(ids.map(id => (id ? { id, kind: 'a', note: 'x' } : { id, kind: 'b' })));\n`);
    }
}

beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'write-contract-flow-perf-'));
    largeRepository(3000);
}, 60_000); // Building the fixture on a slower runner is separate from the measured scan.
afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('the row flow on a large repository', () => {
    it('follows one parameter-fed write in 3,000 files without parsing them all', async () => {
        stores(0, 1);
        const started = performance.now();
        const failures = await new WriteContractGate().run({ cwd: repo });
        const elapsed = performance.now() - started;
        expect(failures.map(f => f.details)).toEqual([expect.stringContaining("don't all set `note`")]);
        expect(elapsed).toBeLessThan(4000);
    }, 60_000);

    it('follows 300 such writes without parsing the repository once per write', async () => {
        stores(1, 300);
        const started = performance.now();
        const failures = await new WriteContractGate().run({ cwd: repo });
        const elapsed = performance.now() - started;
        expect(failures).toHaveLength(300);
        expect(elapsed).toBeLessThan(8000);
    }, 120_000);
});
