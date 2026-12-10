import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextGate } from './context.js';
import { withSampledPicture } from './context-sample.js';

const PICTURE_SAMPLE = 2000;

/**
 * A nine-file change on a large repository spent most of its review in context-drift, which read every source file on
 * each of the review's two passes. A scoped run reads its own files and a bounded, evenly spread sample of the rest.
 */
describe('context-drift on a scoped run', () => {
    let cwd: string;
    beforeEach(async () => { cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'rigour-context-sample-')); });
    afterEach(async () => {
        vi.restoreAllMocks();
        await fs.remove(cwd);
    });

    it('keeps every scoped file and at most the sample of the others, spread across them', () => {
        const files = Array.from({ length: 10_000 }, (_, i) => `src/m${String(i).padStart(5, '0')}.ts`);
        const picked = withSampledPicture(files, new Set(['src/m09999.ts', 'src/m00003.ts']));
        expect(picked).toHaveLength(PICTURE_SAMPLE + 2);
        expect(picked.slice(0, 2)).toEqual(['src/m00003.ts', 'src/m09999.ts']);
        expect(picked.at(-1)! > 'src/m09900.ts').toBe(true);
        expect(withSampledPicture(files.slice(0, 50), new Set(['src/m00001.ts']))).toEqual(files.slice(0, 50));
    });

    it('reads the scoped file and a bounded sample, not the whole repository', async () => {
        for (let i = 0; i < PICTURE_SAMPLE + 500; i++) await fs.outputFile(path.join(cwd, `src/m${i}.ts`), `export function fn${i}() { return ${i}; }\n`);
        await fs.outputFile(path.join(cwd, 'src/changed.ts'), 'export const changed = process.env.API_URL_PROD;\n');
        const read = vi.spyOn(fs, 'readFile');
        const found = await new ContextGate({ context: { enabled: true } } as any).run({ cwd, record: { anchors: [{ type: 'env', id: 'API_URL', confidence: 1 }] } as any, patterns: ['src/changed.ts'] });
        const files = read.mock.calls.map(call => String(call[0]));
        expect(files.length).toBe(PICTURE_SAMPLE + 1);
        expect(files.some(file => file.endsWith('src/changed.ts'))).toBe(true);
        expect(found.every(f => f.files?.includes('src/changed.ts'))).toBe(true);
        expect(found.length).toBeGreaterThan(0);
    }, 30_000);
});
