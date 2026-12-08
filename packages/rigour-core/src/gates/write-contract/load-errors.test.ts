/**
 * Reading the migrations: a file that cannot be read leaves nothing to judge against (the check stays silent), and
 * anything else is a fault in the check that surfaces instead of passing as "no migrations".
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lazyDatabases } from './index.js';
import { GateRunner } from '../runner.js';
import { ConfigSchema } from '../../types/index.js';

const fault = vi.hoisted(() => ({ error: undefined as Error | undefined }));
vi.mock('./contracts.js', async original => {
    const actual = await original<typeof import('./contracts.js')>();
    return { ...actual, replayContracts: (sql: string[]) => { if (fault.error) throw fault.error; return actual.replayContracts(sql); } };
});

let repo: string;
const migration = () => path.join(repo, 'supabase/migrations/20260101000000_init.sql');
const run = () => {
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src/save.ts'), "import { createClient } from '@supabase/supabase-js';\nexport const save = () => createClient('u', 'k').from('acme_jobs').insert({ id: 'a' });\n");
    return new GateRunner(ConfigSchema.parse({ version: 1 })).run(repo, ['src/**/*.ts']);
};

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'write-contract-load-'));
    fs.mkdirSync(path.dirname(migration()), { recursive: true });
    fs.writeFileSync(migration(), 'create table acme_jobs (id uuid primary key, name text not null);\n');
    fault.error = undefined;
});
afterEach(() => {
    fs.chmodSync(migration(), 0o644);
    fs.rmSync(repo, { recursive: true, force: true });
});

describe('reading the migrations', () => {
    it('reads them', async () => {
        expect(await lazyDatabases(repo, [], [])()).toHaveLength(1);
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('does not apply when a migration cannot be read, and says why', async () => {
        fs.chmodSync(migration(), 0o000);
        const databases = lazyDatabases(repo, [], []);
        expect(await databases()).toEqual([]);
        expect(databases.inapplicable).toBe('migrations could not be read');
        expect((await run()).inapplicable).toEqual({ 'write-contract': 'migrations could not be read' });
    });

    it('surfaces a fault in the check instead of reading it as no migrations', async () => {
        fault.error = new TypeError('replay failed');
        await expect(lazyDatabases(repo, [], [])()).rejects.toThrow('replay failed');
    });

    it("a fault in the check is that check's error in rigour check, and every other check still runs", async () => {
        fault.error = new TypeError('replay failed');
        const report = await run();
        expect(report.summary['write-contract']).toBe('ERROR');
        expect(report.failures).toContainEqual(expect.objectContaining({ id: 'write-contract', details: 'replay failed' }));
        expect(Object.entries(report.summary).filter(([id, status]) => id !== 'write-contract' && status !== 'ERROR').length).toBeGreaterThan(5);
    });
});
