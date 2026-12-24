import { describe, expect, it } from 'vitest';
import { changedNames } from './changed-names.js';
import { namesOnLine, readsNames } from './names.js';

const names = (file: string, line: string) => namesOnLine(file, line).map(n => (n.sure ? n.name : `${n.name}?`));

describe('the names on a line', () => {
    it('are what is in quotes, a snake_case key or property in JavaScript, SQL, and a data file\'s keys', () => {
        expect(names('a.ts', "publish('parcel-events', { loyalty_tier: t, nextStop: 1 }, row.wrap_colour)")).toEqual(['parcel-events', 'loyalty_tier', 'wrap_colour']);
        expect(names('a.py', 'x = row["loyalty_tier"]  # not "wrap_colour"')).toEqual(['loyalty_tier']);
        expect(names('a.py', '    loyalty_tier: int')).toEqual(['loyalty_tier?']);
        expect(names('a.py', '    loyalty_tier: int,')).toEqual([]); // an argument
        expect(names('a.rs', '    pub loyalty_tier: u8,')).toEqual(['loyalty_tier?']);
        expect(names('q.sql', 'SELECT loyalty_tier FROM parcel_daily -- wrap_colour')).toEqual(['loyalty_tier', 'parcel_daily']);
        expect(names('t.yaml', 'loyalty_tier: gold')).toEqual(['loyalty_tier']);
        expect(names('r.go', 'r.Get("/v1/parcels/{id}/wrap")')).toEqual(['/v1/parcels/{id}/wrap']);
        expect(names('v.lkml', '  sql_table_name: gold.gifts.parcel_daily ;;')).toEqual(['parcel_daily']);
        expect(names('v.lkml', '  dimension: loyalty_tier {')).toEqual([]);
        expect(names('m.yml', '  - name: parcel_daily')).toEqual(['parcel_daily']);
        expect(namesOnLine('q.sql', 'INSERT INTO gifts.parcel_daily (wrap_colour) SELECT wrap_colour FROM x')).toEqual([{ name: 'parcel_daily', sure: true, as: 'table' }, { name: 'wrap_colour', sure: true, as: 'column' }]);
    });

    it('are never an import, a file, a type of content, a page\'s own class, encoded data, or words everyone uses', () => {
        for (const [file, line] of [
            ['a.ts', "import { x } from 'loyalty-tier-client';"], ['a.ts', "open('loyalty_tier.json')"], ['a.ts', "type = 'application/parcel-wrap'"],
            ['a.tsx', "<Box align='loyalty-tier' />"], ['a.py', 'k = "KLUv/QBYrQAAcAAA8D8AQAAAAA"'], ['a.py', 'x = row["created_at"] or row["content_type"]'], ['a.ts', "// 'loyalty_tier'"],
            ['a.go', '\t"wrap/kettle"'], ['a.go', '\tk "wrap/kettle"'], ['a.ts', 'if (client.get_wrap_id) client.get_wrap_id()'.slice(24)], ['a.ts', 'get_wrap_id?: () => string;'],
            ['q.sql', 'SELECT to_wrapclass(x), pg_policies'], ['q.sql', "SELECT 1 FROM {{ ref('int_wrap_touches') }}"],
        ]) expect(names(file, line), line).toEqual([]);
        for (const file of ['docs/a.md', 'package.json', '.github/workflows/a.yml', 'pnpm-lock.yaml', 'locales/en.json', 'vite.config.ts']) expect(readsNames(file), file).toBe(false);
    });
});

describe('a secret', () => {
    it('is never a name: not in a file that keeps them, not after its key, not on the line under it', () => {
        for (const file of ['credentials.json', 'config/secrets.yaml', 'k8s/db-credentials.yml', '.env.json']) expect(readsNames(file), file).toBe(false);
        for (const [file, line] of [
            ['a.json', '"db_password": "maple-harbour-lantern",'], ['a.py', 'x = os.environ.get("DB_PASSWORD", "maple-harbour-lantern")'],
            ['a.ts', "const botToken = env.X ?? 'maple-harbour-lantern';"], ['q.sql', "CREATE USER w IDENTIFIED BY 'maple-harbour-lantern';"],
        ]) expect(names(file, line).join(), line).not.toContain('maple');
        expect(changed(diff('a.py', ' PASSWORD = (', '-    "maple-harbour-lantern"', '+    "maple-harbour-kettle"', ' )'))).toEqual([]);
    });
});

const diff = (file: string, ...lines: string[]) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,${lines.filter(l => l[0] !== '+').length} +1,${lines.filter(l => l[0] !== '-').length} @@\n${lines.join('\n')}\n`;
const changed = (d: string) => changedNames(d).map(n => `${n.removed ? '-' : ''}${n.added ? '+' : ''}${n.name}${n.to ? `>${n.to}` : ''}`);

describe('the names a change touches', () => {
    it('tells a rename from an edit, and a neighbour from both', () => {
        expect(changed(diff('a.ts', ' loyalty_tier: 1,', '-wrap_note: a,', '+wrap_ribbon: a,', '-parcel_colour: 1,', '+parcel_colour: 2,'))).toEqual(['-wrap_note>wrap_ribbon', '-+parcel_colour', '+wrap_ribbon', 'loyalty_tier']);
    });

    it('takes no line that only moved, no old migration taken out, and no name that became a constant of the same words', () => {
        expect(changed(diff('a.ts', '-  wrap_note: a,', '+wrap_note: a,'))).toEqual([]);
        expect(changed(diff('db/migrations/1.sql', '-CREATE TABLE parcel_daily (wrap_note text);'))).toEqual([]);
        expect(changed(diff('a.py', '-x = row["parcel.wrap"]', '+x = row[PARCEL__WRAP]'))).toEqual([]);
        expect(changed(diff('a.ts', '-wrap_note: a,', '+wrapNote: a,'))).toEqual(['-wrap_note']);
        // A library's method, however else it is written in the change.
        expect(changed(diff('a.ts', '+if (typeof kit.get_wrap_id === fn)', '+  kit.get_wrap_id();'))).toEqual([]);
    });

    it('reads a deleted file under the name it had, and a migration that drops or renames', () => {
        expect(changedNames('diff --git a/x.py b/x.py\n--- a/x.py\n+++ /dev/null\n@@ -1 +0,0 @@\n-topic = "parcel-events"\n')[0]).toMatchObject({ name: 'parcel-events', file: 'x.py', removed: true });
        expect(changed(diff('m/2.sql', '+ALTER TABLE parcel_daily RENAME COLUMN wrap_note TO wrap_ribbon;'))).toEqual(['+parcel_daily', '+wrap_ribbon', '-wrap_note>wrap_ribbon']);
        expect(changed(diff('m/2.py', '+    op.drop_column("parcel_daily", "wrap_note")'))).toEqual(['+parcel_daily', '-wrap_note']);
    });
});
