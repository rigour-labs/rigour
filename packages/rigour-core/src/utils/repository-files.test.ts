import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { repositoryFiles } from './repository-files.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const tmp = (name: string) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), name)); dirs.push(dir); return dir; };

/** A repository with a source file, an ignored one, a link to a folder elsewhere, and two loops back up the tree. */
function tree(git: boolean): string {
    const repo = tmp('repository-files-');
    const elsewhere = tmp('repository-files-elsewhere-');
    fs.writeFileSync(path.join(elsewhere, 'outside.ts'), 'export const o = 1;\n');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src/a.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(repo, 'src/generated.ts'), 'export const g = 1;\n');
    fs.writeFileSync(path.join(repo, '.gitignore'), 'src/generated.ts\n');
    fs.symlinkSync(elsewhere, path.join(repo, 'linked'), 'junction');
    fs.symlinkSync(repo, path.join(repo, 'src/loop'), 'junction');
    fs.symlinkSync(path.join(repo, 'src'), path.join(repo, 'src-again'), 'junction');
    if (git) execFileSync('git', ['init', '-q'], { cwd: repo });
    return repo;
}

describe("a repository's files", () => {
    it('in a git repository: each file once, its .gitignore respected, and no linked folder walked', async () => {
        expect((await repositoryFiles(tree(true), ['**/*.ts'])).sort()).toEqual(['src/a.ts']);
    });

    it('outside one: each file once, and no linked folder walked', async () => {
        expect((await repositoryFiles(tree(false), ['**/*.ts'])).sort()).toEqual(['src/a.ts', 'src/generated.ts']);
    });

    it('leaves out what the ignore patterns name', async () => {
        expect(await repositoryFiles(tree(true), ['**/*.ts'], ['src/**'])).toEqual([]);
    });
});
