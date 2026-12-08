/** The import graph never follows into silence: when no relative import resolves, following says importers were not searched. */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ImportIndex } from './import-index.js';
import { Resolver } from './resolver.js';
import { LimitReached } from './shape.js';
import { Sources } from './sources.js';

let repo: string;
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};

beforeEach(() => { repo = fs.mkdtempSync(path.join(os.tmpdir(), 'import-index-')); });
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('the import graph', () => {
    it('resolves relative imports of source files, and is followed', () => {
        write('src/a.ts', "import { b } from './b';\nimport './style.css';\n");
        write('src/b.ts', 'export const b = 1;\n');
        const index = new ImportIndex([[path.join(repo, 'src/a.ts'), './b'], [path.join(repo, 'src/a.ts'), './style.css']], new Resolver(repo));
        expect(index.unresolved).toBe(false);
        expect(index.importersOf(path.join(repo, 'src/b.ts'))).toEqual([path.join(repo, 'src/a.ts').split(path.sep).join('/')]);
    });

    it('that resolves no relative import of a source file is not followed: importers were not searched', () => {
        write('src/a.ts', "import { b } from './b';\n");
        const index = new ImportIndex([[path.join(repo, 'src/a.ts'), './b'], [path.join(repo, 'src/a.ts'), './style.css']], new Resolver(repo));
        expect(index.unresolved).toBe(true);
        const sources = new Sources(repo, { changed: ['src/a.ts'], repo: ['src/a.ts'] });
        expect(() => sources.importersOf(path.join(repo, 'src/a.ts'))).toThrow(LimitReached);
        try {
            sources.importersOf(path.join(repo, 'src/a.ts'));
        } catch (error) {
            expect(error).toMatchObject({ unsearched: true, note: 'importers not searched: no import in the repository could be resolved' });
        }
    });

    it('with no relative import at all, is simply empty', () => {
        expect(new ImportIndex([['/repo/a.ts', 'lodash']], new Resolver(repo)).unresolved).toBe(false);
    });
});
