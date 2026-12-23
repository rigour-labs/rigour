import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const writes = vi.hoisted(() => ({ count: 0 }));
vi.mock('../storage/context-telemetry.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../storage/context-telemetry.js')>()),
    setContextCacheRecord: async () => { writes.count++; },
}));

const { ensureAutomaticIndex, refreshAutomaticIndex, updateAutomaticIndexForFiles } = await import('./automatic-index.js');

let cwd: string;
beforeEach(() => {
    writes.count = 0;
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-index-'));
    fs.mkdirSync(path.join(cwd, 'src'));
    fs.writeFileSync(path.join(cwd, 'src/a.ts'), 'export function alpha() { return 1; }\n');
    fs.writeFileSync(path.join(cwd, 'src/b.ts'), 'export function beta() { return 2; }\n');
});
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }));

describe('automatic indexing', () => {
    it('writes nothing to the context cache, however many edits it sees', async () => {
        await ensureAutomaticIndex(cwd, { backgroundSemantic: false });
        for (let edit = 0; edit < 5; edit++) {
            fs.writeFileSync(path.join(cwd, 'src/a.ts'), `export function alpha() { return ${edit}; }\n`);
            await updateAutomaticIndexForFiles(cwd, ['src/a.ts']);
        }
        expect(writes.count).toBe(0);
        expect(fs.existsSync(path.join(cwd, '.rigour', 'patterns.json'))).toBe(true);
    });

    it('refreshes only what changed outside an edit: a new file, a changed one and a deleted one, never a test', async () => {
        execFileSync('git', ['-C', cwd, 'init', '-q']);
        expect(await refreshAutomaticIndex(cwd)).toBe(0); // no index yet: not its job to build one
        await ensureAutomaticIndex(cwd, { backgroundSemantic: false });
        expect(await refreshAutomaticIndex(cwd)).toBe(0);
        const later = new Date(Date.now() + 60_000);
        const pulled = (file: string, text: string) => { fs.writeFileSync(path.join(cwd, file), text); fs.utimesSync(path.join(cwd, file), later, later); };
        pulled('src/a.ts', 'export function alphaRenamed() { return 1; }\n');
        pulled('src/c.ts', 'export function gamma() { return 3; }\n');
        pulled('src/c.test.ts', 'export function testHelper() { return 3; }\n');
        fs.rmSync(path.join(cwd, 'src/b.ts'));
        expect(await refreshAutomaticIndex(cwd)).toBe(3);
        const { index } = await updateAutomaticIndexForFiles(cwd, []);
        expect(index.patterns.map(p => p.name).sort()).toEqual(['alphaRenamed', 'gamma']);
    });
});
