/**
 * Reading the migrations: a file that cannot be read leaves nothing to judge against (the check stays silent), and
 * anything else is a fault in the check that surfaces instead of passing as "no migrations".
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lazyDatabases } from './index.js';

const fault = vi.hoisted(() => ({ error: undefined as Error | undefined }));
vi.mock('./contracts.js', async original => {
    const actual = await original<typeof import('./contracts.js')>();
    return { ...actual, replayContracts: (sql: string[]) => { if (fault.error) throw fault.error; return actual.replayContracts(sql); } };
});

let repo: string;
const migration = () => path.join(repo, 'supabase/migrations/20260101000000_init.sql');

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

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('stays silent when a migration cannot be read', async () => {
        fs.chmodSync(migration(), 0o000);
        expect(await lazyDatabases(repo, [], [])()).toEqual([]);
    });

    it('surfaces a fault in the check instead of reading it as no migrations', async () => {
        fault.error = new TypeError('replay failed');
        await expect(lazyDatabases(repo, [], [])()).rejects.toThrow('replay failed');
    });
});
