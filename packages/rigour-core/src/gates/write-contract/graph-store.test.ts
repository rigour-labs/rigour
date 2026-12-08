/** The kept import graph: a record that is not exactly a graph, for exactly this state, is as good as none; failures are retried. */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rigourHome } from '../../utils/user-state.js';
import { readKept, rememberFailure, storeGraph } from './graph-store.js';

let repo: string;
const key = { top: '/repo', prefix: '', state: 'abc\u0000' };
const file = () => path.join(repo, '.rigour', 'import-graph.json');
const OUT_OF_TIME = 'importers not searched: git ran past the time allowed';
const fallbacks = () => path.join(rigourHome(), '.rigour', 'import-graphs');

beforeEach(() => { repo = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-store-')); });
afterEach(() => {
    if (fs.existsSync(path.join(repo, '.rigour'))) fs.chmodSync(path.join(repo, '.rigour'), 0o755);
    fs.rmSync(repo, { recursive: true, force: true });
});

describe('the kept import graph', () => {
    it('is read back for the same state only', () => {
        storeGraph(repo, key, { files: [path.join(repo, 'a.ts')], imports: [[path.join(repo, 'a.ts'), './b']], writes: [path.join(repo, 'a.ts')] }, ['a.ts']);
        expect(readKept(repo, key)).toEqual({ graph: { files: [path.join(repo, 'a.ts')], imports: [[path.join(repo, 'a.ts'), './b']], writes: [path.join(repo, 'a.ts')] }, dirty: ['a.ts'] });
        expect(readKept(repo, { ...key, state: 'def\u0000' })).toEqual({});
    });

    it.each([
        ['a file name that is not a string', { files: [1], imports: [], writes: [], dirty: [] }],
        ['a write that is not a file name', { files: [], imports: [], writes: [2], dirty: [] }],
        ['an import that is not a pair of strings', { files: ['a.ts'], imports: [['a.ts']], writes: [], dirty: [] }],
        ['no list of changed files', { files: ['a.ts'], imports: [], writes: [] }],
        ['not JSON', undefined],
    ])('is as good as none with %s', (_, body) => {
        fs.mkdirSync(path.dirname(file()), { recursive: true });
        fs.writeFileSync(file(), body === undefined ? '{"version":' : JSON.stringify({ version: 4, top: key.top, state: key.state, ...body }));
        expect(readKept(repo, key)).toEqual({});
    });
});

describe('a read that failed', () => {
    const now = 1_000_000_000_000;

    it('is never read as a graph, and says when it is tried again and how to judge now', () => {
        expect(rememberFailure(repo, key, OUT_OF_TIME, true, now)).toBe(`${OUT_OF_TIME}; tried again in 60 s, or run \`rigour check\` to judge now`);
        expect(readKept(repo, key, now + 1000)).toEqual({ failed: `${OUT_OF_TIME}; tried again in 59 s, or run \`rigour check\` to judge now` });
        expect(readKept(repo, { ...key, state: 'def\u0000' }, now)).toEqual({});
    });

    it('out of time once is tried again after a minute, then twice as long on each repeat, up to ten', () => {
        const waits = [0, 1, 2, 3, 4, 5].map(() => rememberFailure(repo, key, OUT_OF_TIME, true, now));
        expect(waits.map(note => Number(/in (\d+) s/.exec(note)![1]))).toEqual([60, 120, 240, 480, 600, 600]);
        expect(readKept(repo, key, now + 601_000)).toEqual({});
    });

    it('that is a hard failure waits ten minutes', () => {
        rememberFailure(repo, key, 'importers not searched: git could not list the imports', false, now);
        expect(readKept(repo, key, now + 599_000).failed).toContain('tried again in 1 s');
        expect(readKept(repo, key, now + 600_000)).toEqual({});
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('is kept in the user\'s state while .rigour cannot be written, and read only while that is so', () => {
        fs.mkdirSync(path.join(repo, '.rigour'), { mode: 0o555 });
        rememberFailure(repo, key, 'importers not searched: the import graph could not be kept', false);
        expect(readKept(repo, key).failed).toContain('could not be kept');
        fs.chmodSync(path.join(repo, '.rigour'), 0o755);
        expect(readKept(repo, key)).toEqual({});
        storeGraph(repo, key, { files: [], imports: [], writes: [] }, []);
        expect(fs.readdirSync(fallbacks()).length).toBe(0);
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('prunes the user\'s records older than a week', () => {
        fs.mkdirSync(fallbacks(), { recursive: true });
        const old = path.join(fallbacks(), 'old.json');
        fs.writeFileSync(old, '{}');
        const week = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
        fs.utimesSync(old, week, week);
        fs.mkdirSync(path.join(repo, '.rigour'), { mode: 0o555 });
        rememberFailure(repo, key, 'importers not searched: the import graph could not be kept', false);
        expect(fs.existsSync(old)).toBe(false);
        expect(fs.readdirSync(fallbacks()).length).toBe(1);
        fs.rmSync(fallbacks(), { recursive: true, force: true });
    });
});
