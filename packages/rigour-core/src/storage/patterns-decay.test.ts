import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type RigourDB } from './db.js';
import { decayPatterns } from './patterns.js';

let dir: string;
let db: RigourDB;
const LONG_AGO = Date.now() - 90 * 24 * 60 * 60 * 1000;
const add = (repo: string, pattern: string, strength: number) => db.run(
    'INSERT INTO patterns (id, repo, pattern, description, strength, times_seen, first_seen, last_seen, source) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)',
    `${repo}:${pattern}`, repo, pattern, 'd', strength, LONG_AGO, LONG_AGO, 'ast');
const strengths = async () => Object.fromEntries((await db.all('SELECT id, strength FROM patterns ORDER BY id') as Array<{ id: string; strength: number }>).map(r => [r.id, Number(r.strength.toFixed(2))]));

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-decay-'));
    db = (await openDatabase(path.join(dir, 'rigour.db')))!;
});
afterEach(async () => {
    await db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('decayPatterns', () => {
    it('decays and prunes only the scanned repository\'s stale patterns, never another repository\'s', async () => {
        await add('github.com/example/scanned', 'ast', 0.5);
        await add('github.com/example/scanned', 'dying', 0.12);
        await add('github.com/example/other', 'ast', 0.5);
        await add('github.com/example/other', 'dying', 0.12);
        await decayPatterns(db, 'github.com/example/scanned', 30);
        expect(await strengths()).toEqual({
            'github.com/example/other:ast': 0.5,
            'github.com/example/other:dying': 0.12,
            'github.com/example/scanned:ast': 0.45,
        });
    });
});
