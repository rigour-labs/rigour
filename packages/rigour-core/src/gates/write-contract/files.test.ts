/** The write prefilter, in-process and for git grep, never leaves out a write the check reads (prefilter ⊇ findWrites). */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CANDIDATE, CANDIDATE_LINE } from './files.js';
import { findWrites } from './writes.js';

const HEAD = "import { createClient } from '@supabase/supabase-js';\nconst db = createClient('u', 'k');\ntype Row = { id: string };\n";
const SHAPES: [string, string][] = [
    ['.insert(rows)', "export const a = (rows: Row[]) => db.from('t').insert(rows);\n"],
    ['.upsert(rows)', "export const a = (rows: Row[]) => db.from('t').upsert(rows);\n"],
    ['.insert (rows)', "export const a = (rows: Row[]) => db.from('t').insert (rows);\n"],
    ['.insert\\n(rows)', "export const a = (rows: Row[]) => db.from('t').insert\n  (rows);\n"],
    ['.\\ninsert(rows)', "export const a = (rows: Row[]) => db.from('t').\n  insert(rows);\n"],
    ['.insert<Row>(rows)', "export const a = (rows: Row[]) => db.from('t').insert<Row>(rows);\n"],
    ['./* c */insert(rows)', "export const a = (rows: Row[]) => db.from('t')./* c */insert(rows);\n"],
    ['. /* c */ upsert (rows)', "export const a = (rows: Row[]) => db.from('t'). /* c */ upsert (rows);\n"],
    ['INSERT INTO', "export const sql = 'INSERT INTO t (id) VALUES ($1)';\n"],
    ['insert\\ninto', "export const sql = `insert\n  into t (id) values ($1)`;\n"],
];

let repo: string;
beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'write-prefilter-'));
    SHAPES.forEach(([, body], i) => fs.writeFileSync(path.join(repo, `s${i}.ts`), HEAD + body));
    execFileSync('git', ['init', '-q'], { cwd: repo });
});
afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('the write prefilter', () => {
    it.each(SHAPES.map(([name, body], i) => [name, body, i] as const))('takes %s, a write the check reads', (_, body, i) => {
        expect(findWrites(`s${i}.ts`, HEAD + body).length).toBeGreaterThan(0);
        expect(CANDIDATE.test(HEAD + body)).toBe(true);
    });

    it('lists, through git grep, every file it takes', () => {
        const listed = execFileSync('git', ['grep', '-l', '-i', '-I', '--untracked', '-E', '-e', CANDIDATE_LINE, '--', '*.ts'], { cwd: repo, encoding: 'utf8' }).split('\n').filter(Boolean).sort();
        expect(listed).toEqual(SHAPES.map((_, i) => `s${i}.ts`).sort());
    });
});
