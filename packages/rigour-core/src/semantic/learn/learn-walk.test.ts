import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { sourceFiles } from './source-files.js';

let dir: string;
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the files a learned rule is tried on', () => {
    it('lists each file once: a linked folder, or a loop back up the tree, is never walked', async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-walk-'));
        fs.mkdirSync(path.join(dir, 'src'));
        fs.writeFileSync(path.join(dir, 'src/a.ts'), 'export const a = 1;\n');
        fs.symlinkSync(dir, path.join(dir, 'src/loop'), 'junction');
        fs.symlinkSync(path.join(dir, 'src'), path.join(dir, 'linked'), 'junction');
        expect(await sourceFiles(dir)).toEqual(['src/a.ts']);
    });
});
