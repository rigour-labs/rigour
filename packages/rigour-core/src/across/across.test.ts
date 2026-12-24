import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { diffFromGit } from '../review/git-diff.js';
import type { Exec } from '../review/reviewer/exec.js';
import { acrossForJudge } from './judge.js';
import { acrossHeading, acrossLines, acrossRepositories, acrossSays, needsLook } from './across.js';
import { endsOf } from './search.js';
import { siblingsOf } from './siblings.js';

let work: string;
const dirOf = (repo: string) => path.join(work, repo);
const git = (repo: string, ...args: string[]) => execFileSync('git', args, { cwd: dirOf(repo), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function write(repo: string, files: Record<string, string>): void {
    for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dirOf(repo), file)), { recursive: true });
        fs.writeFileSync(path.join(dirOf(repo), file), text);
    }
}

function commit(repo: string, files: Record<string, string>, message = 'work'): void {
    write(repo, files);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', message);
}

function repository(repo: string, files: Record<string, string>, origin = `git@github.com:acme/${repo}.git`): void {
    fs.mkdirSync(dirOf(repo), { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 'a@b.c');
    git(repo, 'config', 'user.name', 'A');
    if (origin) git(repo, 'remote', 'add', 'origin', origin);
    commit(repo, files, 'start');
}

const across = (repo: string, more: Partial<Parameters<typeof acrossRepositories>[0]> = {}) => {
    const base = git(repo, 'merge-base', 'main', 'HEAD').trim();
    return acrossRepositories({ cwd: dirOf(repo), diff: diffFromGit(dirOf(repo), { mode: 'since', commit: base }), base, ...more });
};
const said = async (repo: string, more = {}) => (await across(repo, more))?.names.map(n => `${n.kind} ${n.name}`) ?? [];

const ORDERS = `export const send = (order) => post({\n  loyalty_tier: order.tier,\n  gift_wrap_note: order.note,\n});\n`;

beforeEach(() => {
    work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'across-'));
    repository('shop', { 'src/orders.ts': ORDERS });
    repository('warehouse', { 'jobs/pack.py': `def pack(row):\n    tier = row["loyalty_tier"]\n    note = row["gift_wrap_note"]\n` });
});
afterEach(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('a change that reaches another repository', () => {
    it('says a name it renamed is still used there, with what it is now and the exact line', async () => {
        write('shop', { 'src/orders.ts': ORDERS.replace('gift_wrap_note', 'gift_wrap_message') });
        const found = (await across('shop'))!;
        expect(found.names).toHaveLength(1);
        expect(acrossLines(found)).toEqual([
            '- `gift_wrap_note` is gone, now `gift_wrap_message` (src/orders.ts:3), and is still used in warehouse/jobs/pack.py:3',
            'Read 1 repository beside this one on the default branch as last fetched.',
        ]);
        expect(found.names.every(needsLook)).toBe(true);
    });

    it('says nothing when the name is only moved, or is still used in its own repository', async () => {
        commit('shop', { 'src/note.ts': 'export const NOTE = "gift_wrap_note";\n' });
        write('shop', { 'src/orders.ts': ORDERS.replace('gift_wrap_note: order.note', 'other_wrap_kind: 1'), 'src/deep/tier.ts': '    loyalty_tier: order.tier,\n' });
        expect((await across('shop'))?.names.filter(needsLook) ?? []).toEqual([]);
    });

    it('says a name brought in that another repository already has, and one edited', async () => {
        commit('warehouse', { 'jobs/ship.py': 'carrier = row["parcel_carrier_hint"]\n' });
        write('shop', { 'src/orders.ts': ORDERS.replace('order.tier', 'order.level').replace('});', '  parcel_carrier_hint: order.carrier,\n});') });
        expect(await said('shop')).toEqual(['changed loyalty_tier', 'new parcel_carrier_hint']);
    });

    it('is quiet when nothing crosses, about words everyone uses, in tests, and in a file no contract is in', async () => {
        commit('warehouse', { 'jobs/x.py': 'a = row["created_at"]\nb = row["only_in_warehouse"]\nc = "docs_only_name"\nd = "seen_in_a_test"\n' });
        write('shop', { 'src/a.ts': 'x({ created_at: 1, only_in_shop: 2 });\n', 'README.md': '`docs_only_name`\n', 'src/a.test.ts': 'x({ seen_in_a_test: 1 });\n' });
        expect(await across('shop')).toBeUndefined();
    });

    it('does not follow a field two snake_case languages both write their own code in', async () => {
        commit('warehouse', { 'jobs/y.py': 'class Row:\n    pallet_height_cm: int\n' });
        repository('forecast', { 'model.py': 'class Row:\n    pallet_height_cm: int\n' });
        write('forecast', { 'model.py': 'class Row:\n    pallet_height_mm: int\n' });
        expect(await across('forecast')).toBeUndefined();
    });

    it('takes a dropped column of a new migration as a name taken away', async () => {
        repository('schema', { 'migrations/001.sql': 'CREATE TABLE parcels (gift_wrap_note text);\n' });
        write('schema', { 'migrations/002.sql': 'ALTER TABLE parcels DROP COLUMN gift_wrap_note;\n' });
        expect(await said('schema')).toEqual(['removed gift_wrap_note']);
    });
});

describe('what is read', () => {
    it('never a repository of another owner, one with no origin, or another clone of this one', async () => {
        repository('rival', { 'a.py': 'x = row["gift_wrap_note"]\n' }, 'git@github.com:rival/warehouse2.git');
        repository('scratch', { 'a.py': 'x = row["gift_wrap_note"]\n' }, '');
        repository('shop-two', { 'a.py': 'x = row["gift_wrap_note"]\n' }, 'https://github.com/acme/shop');
        fs.rmSync(dirOf('warehouse'), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        write('shop', { 'src/orders.ts': '\n' });
        expect(await across('shop')).toBeUndefined();
    });

    it('reads a repository cloned through an ssh alias with the rest, also an alias that looks like a host', () => {
        fs.writeFileSync(path.join(work, 'ssh'), 'Host github.com-work\n    HostName github.com\n');
        vi.stubEnv('RIGOUR_SSH_CONFIG', path.join(work, 'ssh'));
        git('warehouse', 'remote', 'set-url', 'origin', 'git@github.com-work:acme/warehouse.git');
        expect(siblingsOf(dirOf('shop')).map(s => s.repo)).toEqual(['warehouse']);
        git('warehouse', 'remote', 'set-url', 'origin', 'https://github.com-work/acme/warehouse.git');
        expect(siblingsOf(dirOf('shop'))).toEqual([]);
        vi.unstubAllEnvs();
    });

    it('never a repository of another Rigour profile', async () => {
        const file = path.join(work, 'profiles.json');
        fs.writeFileSync(file, JSON.stringify({ profiles: [{ name: 'client', match: [dirOf('warehouse')] }] }));
        const before = process.env.RIGOUR_PROFILES;
        const home = process.env.RIGOUR_HOME;
        process.env.RIGOUR_PROFILES = file;
        delete process.env.RIGOUR_HOME;
        try {
            write('shop', { 'src/orders.ts': '\n' });
            expect(await across('shop')).toBeUndefined();
        } finally {
            if (before === undefined) delete process.env.RIGOUR_PROFILES; else process.env.RIGOUR_PROFILES = before;
            if (home !== undefined) process.env.RIGOUR_HOME = home;
        }
    });

    it('changes nothing in the other repository', async () => {
        const before = [git('warehouse', 'status', '--porcelain'), git('warehouse', 'for-each-ref'), fs.readdirSync(path.join(dirOf('warehouse'), '.git')).join()];
        write('shop', { 'src/orders.ts': '\n' });
        await across('shop');
        expect([git('warehouse', 'status', '--porcelain'), git('warehouse', 'for-each-ref'), fs.readdirSync(path.join(dirOf('warehouse'), '.git')).join()]).toEqual(before);
    });
});

describe('a feature on several branches', () => {
    beforeEach(() => {
        git('shop', 'checkout', '-q', '-b', 'feat/wrap');
        commit('shop', { 'src/orders.ts': ORDERS.replace('gift_wrap_note', 'gift_wrap_message') });
    });

    it('reads the branch of the same name, so a side already changed there is settled', async () => {
        git('warehouse', 'checkout', '-q', '-b', 'feat/wrap');
        commit('warehouse', { 'jobs/pack.py': 'tier = row["loyalty_tier"]\nnote = row["gift_wrap_message"]\n' });
        git('warehouse', 'checkout', '-q', 'main');
        const found = (await across('shop'))!;
        expect(found.names.filter(needsLook)).toEqual([]);
        expect(found.coverage).toContain("1 on this feature's branch");
    });

    it('pairs branches by the ticket their commits name, and finds the gap from either side', async () => {
        git('warehouse', 'checkout', '-q', '-b', 'pack-notes');
        // What only looks like a ticket pairs nothing.
        commit('shop', { 'src/y.ts': 'export {};\n' }, 'read UTF-8, hash SHA-256');
        commit('warehouse', { 'jobs/x.py': '\n' }, 'UTF-8 and SHA-256');
        expect((await across('shop'))!.coverage).not.toContain("this feature's branch");
        commit('shop', { 'src/x.ts': 'export {};\n' }, 'ACME-204 wrap notes');
        commit('warehouse', { 'jobs/pack.py': 'def pack(row):\n    tier = row["loyalty_tier"]\n    note = row["gift_wrap_note"].strip()\n' }, 'ACME-204: trim the note');
        const found = (await across('warehouse'))!;
        const gap = found.names.find(n => n.name === 'gift_wrap_note')!;
        expect(gap).toMatchObject({ kind: 'removed', repo: 'shop', branch: 'feat/wrap', to: 'gift_wrap_message', ends: [{ repo: 'warehouse', file: 'jobs/pack.py' }] });
    });

    it('asks about a name with no other end when the names around it have theirs, only while both sides are being written', async () => {
        const lines = 'def pack(row):\n    tier = row["loyalty_tier"]\n    note = row["gift_wrap_message"]\n    ribbon = row["ribbon_colour_code"]\n';
        git('warehouse', 'checkout', '-q', '-b', 'other-work');
        commit('warehouse', { 'jobs/pack.py': lines });
        expect(await said('warehouse')).not.toContain('unmatched ribbon_colour_code');
        git('warehouse', 'branch', '-q', '-m', 'feat/wrap');
        commit('shop', { 'src/orders.ts': ORDERS.replace('gift_wrap_note', 'gift_wrap_message').replace('order.tier', 'order.level') });
        const found = (await across('warehouse'))!;
        expect(found.names.find(n => n.kind === 'unmatched')).toMatchObject({ name: 'ribbon_colour_code', ends: [{ repo: 'shop', file: 'src/orders.ts' }] });
    });

    it('reads work not committed yet where the paired branch is checked out', async () => {
        git('warehouse', 'checkout', '-q', '-b', 'feat/wrap');
        write('warehouse', { 'jobs/pack.py': 'tier = row["loyalty_tier"]\nnote = row["gift_wrap_message"]\n' });
        expect((await across('shop'))?.names.filter(needsLook) ?? []).toEqual([]);
        // Also where someone pushed to that branch since: a commit fetched, newer than this checkout's.
        const env = { ...process.env, GIT_COMMITTER_DATE: new Date(Date.now() + 60_000).toISOString() };
        const newer = execFileSync('git', ['commit-tree', '-p', 'HEAD', '-m', 'more', 'HEAD^{tree}'], { cwd: dirOf('warehouse'), encoding: 'utf8', env }).trim();
        git('warehouse', 'update-ref', 'refs/remotes/origin/feat/wrap', newer);
        expect((await across('shop'))?.names.filter(needsLook) ?? []).toEqual([]);
    });
});

describe('a feature whose branches are named differently', () => {
    // A form service lets keys through, a warehouse reads them, a dashboard reads the warehouse, and an extract lands beside another.
    const allow = (keys: string[]) => `package events\n\nvar allowed = map[string]bool{\n${keys.map(k => `\t"${k}": true,\n`).join('')}}\n`;
    const model = (keys: string[]) => `SELECT\n    form_id\n${keys.map(k => `    , ELEMENT_AT(form_content, '${k}') AS ${k}_said\n`).join('')}FROM {{ ref('brz_form_sent') }}\n`;
    const landing = (table: string) => `GRANT SELECT ON TABLE 'parcels.${table}' TO reader;\nCREATE TABLE IF NOT EXISTS parcels.${table} (\n    landed_row_id text PRIMARY KEY,\n    raw_row_text text,\n    landed_file_key text\n);\nSELECT to_regclass('parcels.${table}'), pg_policies FROM pg_catalog;\n`;
    const review = { github: {}, exec: (async () => ({ exitCode: 1, stdout: '', stderr: '' })) as Exec };

    beforeEach(() => {
        repository('forms', { 'events/allow.go': allow(['loyalty_tier', 'parcel_colour']) }, 'https://github.com/acme/forms.git');
        repository('models', { 'models/brz_form_sent.sql': "SELECT form_id, form_content FROM {{ source('raw', 'form_sent') }}\n", 'models/brz_letter_windows.sql': 'SELECT landed_row_id, raw_row_text, landed_file_key FROM parcels.letter_windows_raw\n' });
        repository('dashboards', { 'views/old.view.lkml': 'view: old {\n  sql_table_name: gold.gifts.gld_old_daily ;;\n}\n' });
        repository('extracts', { 'sql/1.sql': 'SELECT 1;\n' });
        for (const [repo, branch] of [['forms', 'wrap/capture'], ['models', 'gift-history'], ['dashboards', 'wrap-dash'], ['extracts', 'landing-windows']]) git(repo, 'checkout', '-q', '-b', branch);
        commit('forms', { 'events/allow.go': allow(['loyalty_tier', 'parcel_colour', 'wrap_history', 'ribbon_page_url']) });
        commit('models', {
            'models/int_wrap_touches.sql': model(['wrap_history', 'ribbon_page_url', 'mail_opt_out_said']),
            'models/gld_wrap_daily.sql': "SELECT wrap_day, wrap_count_total FROM {{ ref('int_wrap_touches') }}\n",
            'models/_wrap.yml': 'models:\n  - name: gld_wrap_daily\n    columns:\n      - name: wrap_count_total\n',
            'models/brz_parcel_windows.sql': "SELECT landed_row_id, raw_row_text FROM {{ source('raw_parcels', 'parcel_windows_raw') }}\n",
        });
        commit('dashboards', { 'views/wrap.view.lkml': 'view: wrap {\n  sql_table_name: gold.gifts.gld_wrap_daily ;;\n  measure: total { sql: ${TABLE}.wrap_count_total ;; }\n}\n' });
        commit('extracts', { 'sql/2.sql': landing('parcel_windows_raw') });
    });

    it('is put together from the author\'s branches that bring in the same names, and says the key the other side does not let through', async () => {
        const found = (await across('models', review))!;
        expect(found.names.find(n => n.kind === 'unmatched')).toMatchObject({ name: 'mail_opt_out_said', repo: 'models', ends: [{ repo: 'forms', branch: 'wrap/capture', file: 'events/allow.go' }] });
        expect(found.names.filter(n => n.kind === 'unmatched').map(n => n.name)).toEqual(['mail_opt_out_said']);
        expect((await across('forms', review))!.names.filter(n => n.kind === 'unmatched').map(n => n.name)).toEqual(['mail_opt_out_said']);
    });

    it('says a table only the other branch builds has to ship first, and never a column, a look-alike table or the database\'s own names', async () => {
        expect(acrossLines((await across('dashboards', review))!)[0]).toBe('- `gld_wrap_daily` (views/wrap.view.lkml:2) is new here, and only on a branch in models@gift-history/models/_wrap.yml:2: one side has to ship first');
        const landed = acrossLines((await across('extracts', review))!);
        expect(landed.slice(0, -1).map(line => /`([^`]+)`/.exec(line)![1])).toEqual(['parcel_windows_raw']);
        expect(landed[0]).not.toContain(' and `');
    });

    it('reads the commit of a branch whose clone has no files on disk, and takes none of them for deleted', async () => {
        for (const file of fs.readdirSync(dirOf('forms')).filter(name => name !== '.git')) fs.rmSync(path.join(dirOf('forms'), file), { recursive: true });
        expect((await across('models', review))!.names.map(n => `${n.kind} ${n.name}`)).toEqual(expect.arrayContaining(['unmatched mail_opt_out_said', 'new wrap_history']));
        expect((await across('models', review))!.names.filter(n => n.kind === 'removed')).toEqual([]);
    });

    it('leaves another person\'s branch, and an agent about to finish, out of the search for names', async () => {
        expect((await across('models'))?.names.filter(n => n.kind === 'unmatched') ?? []).toEqual([]);
        git('forms', '-c', 'user.email=x@y.z', '-c', 'user.name=X', 'commit', '-q', '--amend', '--reset-author', '--no-edit');
        expect((await across('models', review))?.names.filter(n => n.kind === 'unmatched') ?? []).toEqual([]);
    });
});

describe('a search that is not finished', () => {
    it('is said, never taken for nothing found', async () => {
        write('shop', { 'src/orders.ts': ORDERS.replace('gift_wrap_note', 'gift_wrap_message') });
        const found = await across('shop', { timeoutMs: 0 });
        expect(acrossSays(found)).toBe(true);
        expect(acrossHeading(found!)).toContain('could not finish');
        expect(acrossLines(found!)).toEqual([expect.stringMatching(/^Read 1 repository.*Not read in time: shop, warehouse\.$/)]);
    });

    it('reads files itself when there are many names, and finds the same places', async () => {
        const many = Array.from({ length: 60 }, (_, i) => `parcel_kind_${'abcdefghij'[i % 10]}${'klmnop'[Math.floor(i / 10)]}`);
        commit('warehouse', { 'jobs/many.py': `# \u00e9\r\n${many.map(n => `x = row["${n}"]`).join('\n')}\n` });
        for (const ref of ['HEAD', undefined]) {
            const all = (await endsOf({ dir: dirOf('warehouse'), ref }, [...many, 'gift_wrap_note'], 20_000))!;
            for (const name of [many[0], many[59], 'gift_wrap_note']) expect(all.get(name)).toEqual((await endsOf({ dir: dirOf('warehouse'), ref }, [name], 20_000))!.get(name));
            expect(all.get(many[59])).toMatchObject([{ file: 'jobs/many.py', line: 61 }]);
        }
    });
});

describe('the reviewer\'s question', () => {
    it('shows both ends as they are on the branch that was read, with the lines around, and hides a secret', async () => {
        git('warehouse', 'checkout', '-q', '-b', 'feat/wrap');
        commit('warehouse', { 'jobs/pack.py': 'KEY = "AKIAIOSFODNN7EXAMPLQ"\ndef pack(row):\n    tier = int(row["loyalty_tier"])\n    note = row["gift_wrap_note"]\n' });
        git('warehouse', 'checkout', '-q', 'main');
        git('shop', 'checkout', '-q', '-b', 'feat/wrap');
        write('shop', { 'src/orders.ts': ORDERS.replace('order.tier', '"gold"') });
        const asked = acrossForJudge(await across('shop'));
        expect(asked).toContain('does the side that writes it agree with the side that reads it');
        expect(asked).toContain('## loyalty_tier\nedited at shop/src/orders.ts:2: loyalty_tier: "gold",\nother end warehouse@feat/wrap/jobs/pack.py:3:');
        expect(asked).toContain('3:     tier = int(row["loyalty_tier"])');
        expect(asked).not.toContain('AKIAIOSFODNN7EXAMPLQ');
        expect(acrossForJudge(undefined)).toBe('');
    });
});

describe('GitHub, for names with no other end here', () => {
    const answer = (items: unknown[]) => ({ exitCode: 0, stdout: JSON.stringify({ total_count: items.length, incomplete_results: false, items }), stderr: '' });
    const hit = { path: 'export/run.js', repository: { name: 'spreadsheets' }, text_matches: [{ fragment: 'const row = {\n  note: data["gift_wrap_note"],\n' }] };
    const exec = (calls: string[][], reply: ReturnType<typeof answer>): Exec => async (_command, args) => {
        calls.push(args);
        return reply;
    };
    beforeEach(() => {
        fs.rmSync(dirOf('warehouse'), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        write('shop', { 'src/orders.ts': ORDERS.replace('gift_wrap_note', 'gift_wrap_message') });
    });

    it('searches the owner\'s code only when asked, says what that covers, and answers a second run from what it kept', async () => {
        expect(await across('shop')).toBeUndefined();
        const calls: string[][] = [];
        const found = (await across('shop', { github: {}, exec: exec(calls, answer([hit])) }))!;
        expect(acrossLines(found)[0]).toBe('- `gift_wrap_note` is gone, now `gift_wrap_message` (src/orders.ts:3), and is still used in spreadsheets/export/run.js');
        expect(found.coverage).toContain('default branches, files under 384 KB, repositories you can see');
        expect(calls[0].join(' ')).toContain('q="gift_wrap_note" user:acme -repo:acme/shop');
        const asked = calls.length;
        await across('shop', { github: {}, exec: exec(calls, answer([hit])) });
        expect(calls).toHaveLength(asked);
    });

    it('is never sent the value of a secret', async () => {
        const secret = { 'credentials.json': '{ "warehouse_login": "maple-harbour-lantern" }\n', 'src/login.ts': 'export const password = "maple-harbour-kettle";\n' };
        commit('shop', secret);
        git('shop', 'checkout', '-q', '-b', 'rotate');
        write('shop', { 'credentials.json': '{}\n', 'src/login.ts': '\n', 'src/orders.ts': '\n' });
        const calls: string[][] = [];
        await across('shop', { github: {}, exec: exec(calls, answer([])) });
        expect(calls.length).toBeGreaterThan(0);
        expect(JSON.stringify(calls)).not.toContain('maple');
    });

    it('leaves out an answer that only looks like the name, and stops at GitHub\'s limit', async () => {
        const near = { ...hit, text_matches: [{ fragment: 'Gift_Wrap_Note and gift wrap note' }] };
        expect(await across('shop', { github: {}, exec: exec([], answer([near])) })).toBeUndefined();
        const calls: string[][] = [];
        write('shop', { 'src/orders.ts': '\n' });
        fs.rmSync(path.join(dirOf('shop'), '.git/rigour'), { recursive: true, force: true });
        expect(await across('shop', { github: {}, exec: exec(calls, { exitCode: 1, stdout: '', stderr: 'gh: API rate limit exceeded (HTTP 403)' }) })).toBeUndefined();
        expect(calls).toHaveLength(1);
    });
});
