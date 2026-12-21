/** An error in the write contract never costs the edit hook its other gates: it is said in one line, and the rest runs. */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import yaml from 'yaml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runHookChecker } from './checker.js';

vi.mock('../gates/write-contract/writes.js', async original => {
    const actual = await original<typeof import('../gates/write-contract/writes.js')>();
    return { ...actual, findWrites: () => { throw new TypeError('flow failed'); } };
});

let repo: string;
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const KEY = ['AKIA', 'Q3ZT7XWJ9KD2LMNP'].join('');

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-write-contract-errors-'));
    write('rigour.yml', yaml.stringify({ version: 1 }));
    write('package.json', JSON.stringify({ name: 'app', dependencies: { '@supabase/supabase-js': '^2.0.0' } }));
    write('supabase/migrations/20260101000000_jobs.sql', 'create table acme_jobs (id uuid primary key, name text not null);\n');
    write('src/build.ts', 'export const build = (id: string) => ({ id, name: id });\n');
    write('src/save.ts', "import { createClient } from '@supabase/supabase-js';\nimport { build } from './build';\nexport const save = () => createClient('u', 'k').from('acme_jobs').insert(build('a'));\n");
    execFileSync('git', ['init', '-q'], { cwd: repo });
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('an error in the write contract at the edit', () => {
    it('is one line, and the other gates still block what they find', async () => {
        write('src/save.ts', `${fs.readFileSync(path.join(repo, 'src/save.ts'), 'utf8')}export const key = '${KEY}';\n`);
        const result = await runHookChecker({ cwd: repo, files: ['src/save.ts'], write_budget_ms: 60_000 });
        expect(result.status).toBe('fail');
        expect(result.failures).toEqual([expect.objectContaining({ gate: 'security-patterns' })]);
        expect(result.info).toEqual(['write contract: not judged: the check failed (flow failed)']);
    });

    it('in following an edit to the writes it feeds, is one line too', async () => {
        const result = await runHookChecker({ cwd: repo, files: ['src/build.ts'], write_budget_ms: 60_000 });
        expect(result.status).toBe('pass');
        expect(result.info).toEqual(['write contract: not judged: the check failed (flow failed)']);
    });
});
