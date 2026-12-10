import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileScanner } from './scanner.js';

/**
 * The base pass unpacks the base commit (its committed symlinks too) and links node_modules into it; a walk that
 * followed a symlinked folder could read the whole disk, or loop. A symlinked folder is never walked; a symlinked file is listed, even one
 * that leads nowhere, so a check can see where it leads.
 */
let root: string;
let outside: string;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-links-'));
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-outside-'));
    fs.writeFileSync(path.join(outside, 'far.ts'), 'export const far = 1;\n');
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src/own.ts'), 'export const own = 1;\n');
    fs.symlinkSync(outside, path.join(root, 'src/elsewhere'), 'junction');
    fs.symlinkSync(root, path.join(root, 'src/loop'), 'junction');
    fs.symlinkSync(path.join(outside, 'far.ts'), path.join(root, 'src/linked.ts'));
    fs.symlinkSync(path.join(outside, 'gone.ts'), path.join(root, 'src/broken.ts'));
});
afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
});

describe('FileScanner on a tree with symlinked folders', () => {
    it('lists the tree\'s own files and its symlinked files, and never walks into a symlinked folder', async () => {
        expect(await FileScanner.findFiles({ cwd: root, patterns: ['**/*.ts'] })).toEqual(['src/broken.ts', 'src/linked.ts', 'src/own.ts']);
    });
});
