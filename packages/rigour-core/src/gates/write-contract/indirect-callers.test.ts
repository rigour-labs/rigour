/** A function whose callers can reach it unseen (a re-export, `require()`): its write is not judged, never judged on the callers found. */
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
    const report = await new GateRunner(ConfigSchema.parse({ version: 1 })).run(repo, ['src/**/*.ts', 'src/**/*.js']);
    return { details: report.failures.filter(f => f.id === 'write-contract').map(f => f.details), unjudged: (report.unjudged?.['write-contract'] ?? []).map(u => u.note ?? u.reason) };
};
const SAVE = `import { createClient } from '@supabase/supabase-js';
const supabase = createClient('https://example.supabase.co', 'anon');
export async function save(rows: object[]) {
  await supabase.from('acme_ledger').insert(rows);
}
`;

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'write-contract-indirect-'));
    write('supabase/migrations/20260101000000_ledger.sql', 'create table acme_ledger (id uuid primary key, account_id uuid not null);\n');
    write('src/save.ts', SAVE);
    write('src/direct.ts', "import { save } from './save';\nexport const direct = () => save([{ id: 'a', account_id: 'b' }]);\n");
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('callers the flow cannot see', () => {
    it('judges the write on its callers when every one imports it', async () => {
        expect(await check()).toEqual({ details: [], unjudged: [] });
    });

    it.each([
        ['a named re-export', "export { save } from './save';\n"],
        ['an `export *`', "export * from './save';\n"],
    ])('does not judge the write when %s can hide callers', async (_, barrel) => {
        write('src/index.ts', barrel);
        write('src/via.ts', "import { save } from './index';\nexport const via = () => save([{ id: 'c' }]);\n");
        expect(await check()).toEqual({ details: [], unjudged: ['callers through a re-export not followed'] });
    });

    it.each([
        ['`export { save }`', "import { save } from './save';\nexport { save };\n"],
        ['`export { save as store }`', "import { save } from './save';\nexport { save as store };\n"],
        ['`export default save`', "import { save } from './save';\nexport default save;\n"],
        ['`export const store = save`', "import { save } from './save';\nexport const store = save;\n"],
        ['`export const store = ns.save`', "import * as ns from './save';\nexport const store = ns.save;\n"],
        ['`export const db = { save }`', "import { save } from './save';\nexport const db = { save };\n"],
        ['`module.exports = { save }`', "import { save } from './save';\nmodule.exports = { save };\n"],
        ['`exports.store = save`', "import { save } from './save';\nexports.store = save;\n"],
        ['`const s = save; export { s }`', "import { save } from './save';\nconst s = save;\nexport { s };\n"],
    ])('does not judge the write when a module hands the import on with %s', async (_, barrel) => {
        write('src/index.ts', barrel);
        expect(await check()).toEqual({ details: [], unjudged: ['callers through a re-export not followed'] });
    });

    it('still judges it when a module only calls the import', async () => {
        write('src/index.ts', "import { save } from './save';\nexport const store = () => save([{ id: 'c', account_id: 'd' }]);\n");
        expect(await check()).toEqual({ details: [], unjudged: [] });
    });

    it('does not judge the write when a caller loads its module with `import s = require()`', async () => {
        write('src/legacy.ts', "import s = require('./save');\nexport const legacy = () => s.save([{ id: 'c' }]);\n");
        expect(await check()).toEqual({ details: [], unjudged: ['callers through require() or import() not followed'] });
    });

    it('does not judge the write when a caller loads its module with require()', async () => {
        write('src/legacy.js', "const { save } = require('./save');\nsave([{ id: 'c' }]);\n");
        expect(await check()).toEqual({ details: [], unjudged: ['callers through require() or import() not followed'] });
    });
});
