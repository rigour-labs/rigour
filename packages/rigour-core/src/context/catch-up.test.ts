import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDefaultIndexPath, readIndex, savePatternIndex } from '../pattern-index/index-store.js';
import { catchUpIndex, ensureAutomaticIndex, indexEditedFiles, refreshAutomaticIndex } from './automatic-index.js';
import { beginCatchUp, endCatchUp } from './catch-up-claim.js';

let cwd: string;
const at = (file: string) => path.join(cwd, file);
const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), text);
};
const names = () => readIndex(getDefaultIndexPath(cwd))!.patterns.map(p => p.name).sort();

beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'catch-up-'));
    execFileSync('git', ['-C', cwd, 'init', '-q']);
});
afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('an index the files have moved away from', () => {
    it('after a pull of more files than a briefing waits for, is caught up whole by one run, and is then up to date', async () => {
        const files = Array.from({ length: 210 }, (_, i) => `src/f${i}.ts`);
        for (const [i, file] of files.entries()) write(file, `export function before${i}() { return ${i}; }\n`);
        await ensureAutomaticIndex(cwd, { backgroundSemantic: false });
        const later = new Date(Date.now() + 1000);
        for (const [i, file] of files.entries()) {
            write(file, `export function ${i < 5 ? 'before' : 'after'}${i}() { return ${i}; }\n`);
            fs.utimesSync(at(file), later, later);
        }
        expect(await refreshAutomaticIndex(cwd)).toBe(0);
        await new Promise(resolve => setTimeout(resolve, 1100));
        await catchUpIndex(cwd);
        expect(names().filter(name => name.startsWith('before'))).toEqual(['before0', 'before1', 'before2', 'before3', 'before4']);
        // The five written again with the same text are not taken for changed by every session from here on.
        expect(await refreshAutomaticIndex(cwd)).toBe(0);
        write('src/new.ts', 'export function later() { return 1; }\n');
        expect(await refreshAutomaticIndex(cwd)).toBe(1);
    });

    it('is caught up by one process at a time, and by another only when the first is long gone', () => {
        expect(beginCatchUp(cwd)).toBe(true);
        expect(beginCatchUp(cwd)).toBe(false);
        vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000);
        expect(beginCatchUp(cwd)).toBe(true);
        endCatchUp(cwd);
        expect(beginCatchUp(cwd)).toBe(true);
    });

    it('sees a file replaced by one written long before', async () => {
        write('src/a.ts', 'export function loadThing() { return 1; }\n');
        write('old.txt', 'export function loadMoved() { return 1; }\n');
        const long = new Date(Date.now() - 86_400_000);
        fs.utimesSync(at('old.txt'), long, long);
        await ensureAutomaticIndex(cwd, { backgroundSemantic: false });
        await new Promise(resolve => setTimeout(resolve, 20));
        fs.renameSync(at('old.txt'), at('src/a.ts'));
        expect(await refreshAutomaticIndex(cwd)).toBe(1);
        expect(names()).toEqual(['loadMoved']);
    });

    it('takes in what is edited after it was written whole, however long the path of the file edited first', async () => {
        const deep = `src/${'folder/'.repeat(24)}a.ts`;
        write(deep, 'export function firstName() { return 1; }\n');
        await ensureAutomaticIndex(cwd, { backgroundSemantic: false });
        for (const name of ['secondName', 'thirdName']) {
            write(deep, `export function ${name}() { return 1; }\n`);
            await indexEditedFiles(cwd, [deep]);
            if (name === 'secondName') await savePatternIndex(readIndex(getDefaultIndexPath(cwd))!, getDefaultIndexPath(cwd));
            expect(names()).toEqual([name]);
        }
    });

    it('keeps a file that starts with a function without a name, as an edit half done has', async () => {
        write('src/web.js', 'export function load() { return 1; }\n');
        await ensureAutomaticIndex(cwd, { backgroundSemantic: false });
        write('src/web.js', 'function (req, res) { res.end(); }\nexport function load() { return 2; }\n');
        await indexEditedFiles(cwd, ['src/web.js']);
        expect(names()).toEqual(['load']);
    });
});
