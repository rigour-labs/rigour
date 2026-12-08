/**
 * An independent review reads a checkout it does not trust: with `block: true`, a change must not turn the write
 * contract's block into a pass by making the migrations unreadable or the check crash. Locally the same is a note.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { reviewChange } from '../../review/review.js';
import { WriteContractGate } from './index.js';
import type { UnjudgedWrite } from './unjudged.js';
import { ConfigSchema } from '../../types/index.js';

let repo: string;
let outside: string;
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
const config = ConfigSchema.parse({ version: 1, gates: { write_contract: { block: true }, unused_exports: { enabled: false }, orphan_files: { enabled: false }, hallucinated_imports: { enabled: false } } });
const review = (independent: boolean) => reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, ...(independent ? { trustedRef: 'main' } : {}) });
const UNEVEN = `import { createClient } from '@supabase/supabase-js';
const supabase = createClient('https://example.supabase.co', 'anon');
export const sync = (orgId: string) =>
  supabase.from('acme_jobs').upsert([{ org_id: orgId, name: 'a', ran_at: 'x' }, { org_id: orgId, name: 'b' }]);
`;
/** The change: a write the database rejects, and `extra` (a migration or source the change adds). */
const change = (extra: () => void) => {
    write('src/sync.ts', UNEVEN);
    extra();
    git('add', '-A');
    git('commit', '-qm', 'change');
};
const link = (rel: string, target: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.symlinkSync(target, path.join(repo, rel));
};
/** A file outside the checkout this process cannot read. */
const unreadable = () => {
    const file = path.join(outside, 'secret.sql');
    fs.writeFileSync(file, 'create table secret (id int);');
    fs.chmodSync(file, 0o000);
    return file;
};
/** A file of `mb` MB that takes no disk (sparse). */
const sparse = (file: string, mb: number) => {
    fs.writeFileSync(file, '');
    fs.truncateSync(file, mb * 1024 * 1024);
    return file;
};

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'write-contract-untrusted-'));
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'write-contract-outside-'));
    write('supabase/migrations/20260101000000_jobs.sql', 'create table acme_jobs (id bigint generated always as identity primary key, org_id uuid not null, name text not null, ran_at timestamptz not null default now());');
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'change');
});
afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.chmodSync(outside, 0o700);
    for (const file of fs.readdirSync(outside)) fs.chmodSync(path.join(outside, file), 0o600);
    fs.rmSync(outside, { recursive: true, force: true });
});

// Each runs a whole review, on a busy machine well past vitest's default 5 s; their time is not what they test.
describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('the write contract under an independent review with block: true', () => {
    it('blocks the write when nothing is wrong with the checkout, and judges a migration linked inside it', async () => {
        change(() => link('supabase/migrations/20260102000000_more.sql', '20260101000000_jobs.sql'));
        const result = await review(true);
        expect(result.status).toBe('FAIL');
        expect(result.findings.map(f => f.id)).toEqual(['write-contract']);
    }, 30_000);

    it('fails closed on a migration linked outside the checkout that cannot be read; locally it is a note', async () => {
        change(() => link('supabase/migrations/zz.sql', unreadable()));
        const independent = await review(true);
        expect(independent.status).toBe('ERROR');
        expect(independent.report?.failures.find(f => f.id === 'write-contract')?.details).toBe('not read in an independent or CI review: `supabase/migrations/zz.sql` leads outside the repository');
        const local = await review(false);
        expect(local.status).toBe('PASS');
        expect(local.report?.inapplicable).toEqual({ 'write-contract': 'migrations could not be read' });
    }, 30_000);

    it('fails closed the same in CI, with no base to trust: CI never trusts the checkout', async () => {
        change(() => link('supabase/migrations/zz.sql', unreadable()));
        process.env.CI = 'true';
        try {
            expect((await review(false)).status).toBe('ERROR');
        } finally {
            delete process.env.CI;
        }
    }, 30_000);

    it('fails closed on a migration too large to read; locally it is a note naming the cap', async () => {
        // Outside, too large to read as one string; inside, past the cap.
        change(() => {
            link('supabase/migrations/zz.sql', sparse(path.join(outside, 'huge.sql'), 600));
            sparse(path.join(repo, 'supabase/migrations/zz_inside.sql'), 21);
        });
        const independent = await review(true);
        expect(independent.status).toBe('ERROR');
        expect(independent.report?.summary['write-contract']).toBe('ERROR');
        fs.rmSync(path.join(repo, 'supabase/migrations/zz.sql'));
        expect((await review(true)).report?.failures.find(f => f.id === 'write-contract')?.details).toBe('not read in an independent or CI review: `supabase/migrations/zz_inside.sql` is over 20 MB');
        // Locally there is no base to compare with, and git shows the file only as binary: it is left out, said, and the rest read.
        const local = await review(false);
        expect(local.status).toBe('FAIL');
        expect(local.findings.map(f => f.id)).toEqual(['write-contract']);
    }, 60_000);

    it('fails closed on a changed source linked outside the checkout; locally it reads it', async () => {
        fs.writeFileSync(path.join(outside, 'leak.ts'), 'export const leak = 1;\n');
        change(() => link('src/leak.ts', path.join(outside, 'leak.ts')));
        const independent = await review(true);
        expect(independent.status).toBe('ERROR');
        expect(independent.report?.failures.find(f => f.id === 'write-contract')?.details).toBe('not read in an independent or CI review: `src/leak.ts` leads outside the repository');
        expect((await review(false)).status).toBe('FAIL');
    }, 30_000);

    // The gate alone: every other gate reading 21 MB would be the test's time, not this.
    it('does not read a source past the cap: locally a write not judged, in an independent review an error', async () => {
        sparse(path.join(repo, 'big.ts'), 21);
        const gate = new WriteContractGate({ block: true });
        let unjudged: UnjudgedWrite[] = [];
        expect(await gate.run({ cwd: repo, patterns: ['big.ts'], unjudged: writes => { unjudged = writes; } })).toEqual([]);
        expect(unjudged).toEqual([expect.objectContaining({ file: 'big.ts', reason: 'limit', note: 'not read: `big.ts` is over 20 MB' })]);
        await expect(gate.run({ cwd: repo, patterns: ['big.ts'], untrusted: true })).rejects.toThrow('not read in an independent or CI review: `big.ts` is over 20 MB');
    });

    it('skips a migration past the cap that the change never touched, with a note, and reads the rest', async () => {
        git('checkout', '-q', 'main');
        sparse(path.join(repo, 'supabase/migrations/20250101000000_seed.sql'), 21);
        git('add', '-A');
        git('commit', '-qm', 'seed');
        git('checkout', '-qB', 'change');
        change(() => undefined);
        for (const independent of [true, false]) {
            const result = await review(independent);
            expect(result.status).toBe('FAIL');
            expect(result.findings.map(f => f.id)).toEqual(['write-contract']);
        }
        let unjudged: UnjudgedWrite[] = [];
        await new WriteContractGate({ block: true }).run({ cwd: repo, untrusted: true, unjudged: writes => { unjudged = writes; } });
        expect(unjudged).toEqual([expect.objectContaining({ file: 'supabase/migrations/20250101000000_seed.sql', reason: 'limit', note: 'migration not read: `supabase/migrations/20250101000000_seed.sql` is over 20 MB (the others were)' })]);
    }, 60_000);

    it('reads, in a repository run from a package, a migration linked elsewhere inside the repository', async () => {
        write('shared/migrations/20260101000000_jobs.sql', fs.readFileSync(path.join(repo, 'supabase/migrations/20260101000000_jobs.sql'), 'utf8'));
        const app = path.join(repo, 'packages/app');
        fs.mkdirSync(path.join(app, 'supabase/migrations'), { recursive: true });
        fs.symlinkSync('../../../../shared/migrations/20260101000000_jobs.sql', path.join(app, 'supabase/migrations/20260101000000_jobs.sql'));
        write('packages/app/src/sync.ts', UNEVEN);
        const gate = new WriteContractGate({ block: true });
        expect((await gate.run({ cwd: app, patterns: ['src/sync.ts'], untrusted: true })).map(f => f.id)).toEqual(['write-contract']);
        fs.symlinkSync(unreadable(), path.join(app, 'supabase/migrations/zz.sql'));
        await expect(gate.run({ cwd: app, patterns: ['src/sync.ts'], untrusted: true })).rejects.toThrow('`supabase/migrations/zz.sql` leads outside the repository');
    }, 30_000);
});
