/** Writes on clients it cannot or can trace, and a repository with no migrations at all. */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GateRunner } from '../runner.js';
import { reviewChange } from '../../review/review.js';
import { unjudgedLines } from '../../services/report-notes.js';
import { ConfigSchema } from '../../types/index.js';

let repo: string;
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const run = async () => {
    const report = await new GateRunner(ConfigSchema.parse({ version: 1 })).run(repo, ['src/**/*.ts']);
    return { ...report, failures: report.failures.filter(f => f.id === 'write-contract') };
};
const MIGRATION = 'create table acme_jobs (id uuid primary key, name text not null, ran_at timestamptz not null default now());\n';
const UNEVEN = "[{ id: '1', name: 'a', ran_at: 'x' }, { id: '2', name: 'b' }]";

beforeEach(() => { repo = fs.mkdtempSync(path.join(os.tmpdir(), 'write-contract-clients-')); });
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('the client a write is on', () => {
    it('follows a tsconfig paths alias to the client module', async () => {
        write('supabase/migrations/20260101000000_jobs.sql', MIGRATION);
        write('tsconfig.json', '{\n  // the app\'s aliases\n  "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } }\n}\n');
        write('src/lib/db.ts', "import { createClient } from '@supabase/supabase-js';\nexport const db = createClient('https://example.supabase.co', 'anon');\n");
        write('src/jobs.ts', `import { db } from '@/lib/db';\nexport const save = () => db.from('acme_jobs').upsert(${UNEVEN});\n`);
        const report = await run();
        expect(report.failures.map(f => f.details)).toEqual([expect.stringContaining("don't all set `ran_at`")]);
    });

    it('records a write on a client it cannot trace, in a file that never names supabase, as not judged', async () => {
        write('supabase/migrations/20260101000000_jobs.sql', MIGRATION);
        write('src/jobs.ts', `import { db } from '~/lib/db';\nexport const save = () => db.from('acme_jobs').upsert(${UNEVEN});\nexport const other = (store: { from(t: string): any }) => store.from('acme_jobs').insert({ id: '1', name: 'a' });\n`);
        const report = await run();
        expect(report.failures).toEqual([]);
        expect(report.unjudged?.['write-contract']?.map(u => [u.line, u.reason])).toEqual([[2, 'client'], [3, 'client']]);
    });
});

describe('a repository with no migrations', () => {
    it('does not apply: one information line, the writes it saw only in the report for a review to place', async () => {
        write('src/jobs.ts', `import { createClient } from '@supabase/supabase-js';\nexport const save = () => createClient('u', 'k').from('acme_jobs').upsert(${UNEVEN});\n`);
        const report = await run();
        expect(report.summary['write-contract']).toBe('PASS');
        expect(report.unjudged?.['write-contract']?.map(u => u.line)).toEqual([2]);
        expect(report.inapplicable).toEqual({ 'write-contract': 'no migrations found' });
        expect(unjudgedLines(report)).toEqual(['write contract: no migrations found']);
    });

    it('in a review, says it does not apply only when the change touched a write it saw', async () => {
        const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
        const jobs = `import { createClient } from '@supabase/supabase-js';\nexport const save = () => createClient('u', 'k').from('acme_jobs').upsert(${UNEVEN});\nexport const label = 'jobs';\n`;
        write('src/jobs.ts', jobs);
        git('init', '-q', '-b', 'main');
        git('add', '-A');
        git('commit', '-qm', 'jobs');
        const config = ConfigSchema.parse({ version: 1, gates: { unused_exports: { enabled: false }, orphan_files: { enabled: false }, hallucinated_imports: { enabled: false } } });
        write('src/jobs.ts', jobs.replace("'jobs';", "'acme jobs';"));
        const elsewhere = await reviewChange({ cwd: repo, config });
        expect(elsewhere.report?.inapplicable).toBeUndefined();
        expect(elsewhere.report?.unjudged).toBeUndefined();
        write('src/jobs.ts', jobs.replace('.upsert(', '.upsert(').replace("{ id: '2', name: 'b' }", "{ id: '3', name: 'b' }"));
        const touched = await reviewChange({ cwd: repo, config });
        expect(touched.report?.inapplicable).toEqual({ 'write-contract': 'no migrations found' });
        expect(touched.report?.unjudged).toBeUndefined();
    }, 30_000);
});
