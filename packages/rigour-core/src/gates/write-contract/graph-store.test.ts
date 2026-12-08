/** The kept import graph: a record that is not exactly a graph, for exactly this state, is as good as none. */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readStoredGraph, recalledFailure, rememberFailure, storeGraph } from './graph-store.js';

let repo: string;
const key = { top: '/repo', prefix: '', state: 'abc\u0000' };
const file = () => path.join(repo, '.rigour', 'import-graph.json');

beforeEach(() => { repo = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-store-')); });
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('the kept import graph', () => {
    it('is read back for the same state only', () => {
        storeGraph(repo, key, { files: [path.join(repo, 'a.ts')], imports: [[path.join(repo, 'a.ts'), './b']] }, ['a.ts']);
        expect(readStoredGraph(repo, key)).toEqual({ graph: { files: [path.join(repo, 'a.ts')], imports: [[path.join(repo, 'a.ts'), './b']] }, dirty: ['a.ts'] });
        expect(readStoredGraph(repo, { ...key, state: 'def\u0000' })).toBeUndefined();
    });

    it.each([
        ['a file name that is not a string', { files: [1], imports: [], dirty: [] }],
        ['an import that is not a pair of strings', { files: ['a.ts'], imports: [['a.ts']], dirty: [] }],
        ['no list of changed files', { files: ['a.ts'], imports: [] }],
        ['not JSON', undefined],
    ])('is as good as none with %s', (_, body) => {
        fs.mkdirSync(path.dirname(file()), { recursive: true });
        fs.writeFileSync(file(), body === undefined ? '{"version":' : JSON.stringify({ version: 2, top: key.top, state: key.state, ...body }));
        expect(readStoredGraph(repo, key)).toBeUndefined();
    });

    it('never reads a remembered failure as a graph, and recalls it for a while only', () => {
        rememberFailure(repo, key, 'importers not searched: git ran past the time allowed');
        expect(readStoredGraph(repo, key)).toBeUndefined();
        expect(recalledFailure(repo, key)).toBe('importers not searched: git ran past the time allowed');
        expect(recalledFailure(repo, key, Date.now() + 11 * 60 * 1000)).toBeUndefined();
        expect(recalledFailure(repo, { ...key, state: 'def\u0000' })).toBeUndefined();
    });
});
