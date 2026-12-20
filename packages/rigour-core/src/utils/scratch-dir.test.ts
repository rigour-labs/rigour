import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { scratchDir, withScratchDir } from './scratch-dir.js';

describe('scratch folders', () => {
    it('makes a folder in the temporary directory and removes it, twice harmlessly', () => {
        const scratch = scratchDir('rigour-scratch-test-');
        expect(scratch.dir.startsWith(path.join(os.tmpdir(), 'rigour-scratch-test-'))).toBe(true);
        fs.writeFileSync(path.join(scratch.dir, 'a.txt'), 'x');
        scratch.remove();
        expect(fs.existsSync(scratch.dir)).toBe(false);
        expect(() => scratch.remove()).not.toThrow();
    });

    it('removes the folder when the work throws', async () => {
        let seen = '';
        await expect(withScratchDir('rigour-scratch-test-', async dir => {
            seen = dir;
            fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
            throw new Error('boom');
        })).rejects.toThrow('boom');
        expect(seen).not.toBe('');
        expect(fs.existsSync(seen)).toBe(false);
    });

    it('leaves no SIGINT listener behind once every folder is removed', async () => {
        const before = process.listenerCount('SIGINT');
        await withScratchDir('rigour-scratch-test-', async () => {
            expect(process.listenerCount('SIGINT')).toBeGreaterThanOrEqual(before);
        });
        expect(process.listenerCount('SIGINT')).toBe(before);
    });
});
