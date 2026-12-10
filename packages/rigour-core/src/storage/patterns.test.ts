import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type RigourDB } from './db.js';
import { decayPatterns, getPatterns, reinforcePattern } from './patterns.js';

let dir: string;
let db: RigourDB;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-patterns-'));
    db = (await openDatabase(path.join(dir, 'rigour.db')))!;
});
afterEach(async () => {
    await db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('decayPatterns', () => {
    it("decays and prunes only the scanned repository's patterns, never another's", async () => {
        for (const repo of ['acme/scanned', 'acme/other']) {
            await reinforcePattern(db, repo, 'stale', 'old', 'ast');
            await reinforcePattern(db, repo, 'dying', 'old', 'ast');
        }
        const old = Date.now() - 60 * 24 * 60 * 60 * 1000;
        await db.run('UPDATE patterns SET last_seen = ?', old);
        await db.run("UPDATE patterns SET strength = 0.12 WHERE pattern = 'dying'");

        expect(await decayPatterns(db, 'acme/scanned', 30)).toBe(2);

        const scanned = await getPatterns(db, 'acme/scanned');
        expect(scanned.map(p => [p.pattern, Number(p.strength.toFixed(2))])).toEqual([['stale', 0.25]]);
        const other = await getPatterns(db, 'acme/other');
        expect(other.map(p => [p.pattern, Number(p.strength.toFixed(2))]).sort()).toEqual([['dying', 0.12], ['stale', 0.3]]);
    });
});
