import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileScanner } from './scanner.js';

let root: string;
let outside: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'scanner-links-'));
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'scanner-outside-'));
    fs.mkdirSync(path.join(root, 'packages/app/src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'packages/app/src/index.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(outside, 'secret.ts'), 'export const b = 2;\n');
    // A workspace link back up the tree (a loop), and a link to a folder outside the repository.
    fs.symlinkSync(path.join(root, 'packages'), path.join(root, 'packages/app/src/workspace'), 'junction');
    fs.symlinkSync(outside, path.join(root, 'packages/app/src/vendor-link'), 'junction');
});
afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    fs.rmSync(outside, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('a walk of the repository', () => {
    it('never goes through a symbolic link: a loop back up the tree, or a folder outside the repository', async () => {
        // Through the links, a monorepo's walk listed its packages again under every link to them, and files outside it.
        expect(await FileScanner.findFiles({ cwd: root, patterns: ['**/*.ts'] })).toEqual(['packages/app/src/index.ts']);
    });
});
