import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { repositoryFiles } from './repository-files.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const tmp = (name: string) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), name)); dirs.push(dir); return dir; };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.test', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf8' });

/**
 * A repository with a tracked source file, an untracked one, an ignored one, a link to a folder elsewhere, and two
 * loops back up the tree ('junction' links on Windows, where git's own walk of untracked files enters them).
 */
function tree(init: boolean): string {
    const repo = tmp('repository-files-');
    const elsewhere = tmp('repository-files-elsewhere-');
    fs.writeFileSync(path.join(elsewhere, 'outside.ts'), 'export const o = 1;\n');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src/a.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(repo, 'src/generated.ts'), 'export const g = 1;\n');
    fs.writeFileSync(path.join(repo, '.gitignore'), 'src/generated.ts\n');
    if (init) {
        git(repo, 'init', '-q');
        git(repo, 'add', '-A');
        git(repo, 'commit', '-qm', 'base');
    }
    fs.writeFileSync(path.join(repo, 'src/new.ts'), 'export const n = 1;\n');
    fs.symlinkSync(elsewhere, path.join(repo, 'linked'), 'junction');
    fs.symlinkSync(repo, path.join(repo, 'src/loop'), 'junction');
    fs.symlinkSync(path.join(repo, 'src'), path.join(repo, 'src-again'), 'junction');
    return repo;
}

describe("a repository's files", () => {
    it('in a git repository: tracked and untracked files once each, never an ignored one, and no linked folder walked', async () => {
        expect((await repositoryFiles(tree(true), ['**/*.ts'])).sort()).toEqual(['src/a.ts', 'src/new.ts']);
    }, 20_000);

    it('outside one: each file once, its .gitignore still respected, and no linked folder walked', async () => {
        expect((await repositoryFiles(tree(false), ['**/*.ts'])).sort()).toEqual(['src/a.ts', 'src/new.ts']);
    }, 20_000);

    it('asks a submodule about its own untracked files, and never lists an ignored file when one sits there', async () => {
        // One untracked file inside a submodule made the single check-ignore call fail, and every ignored file was listed.
        const lib = tmp('repository-files-lib-');
        fs.writeFileSync(path.join(lib, 'lib.ts'), 'export const l = 1;\n');
        fs.writeFileSync(path.join(lib, '.gitignore'), 'cache.ts\n');
        git(lib, 'init', '-q');
        git(lib, 'add', '-A');
        git(lib, 'commit', '-qm', 'lib');
        const repo = tree(true);
        git(repo, 'submodule', '-q', 'add', lib, 'vendor/lib');
        fs.writeFileSync(path.join(repo, 'vendor/lib/draft.ts'), 'export const d = 1;\n');
        fs.writeFileSync(path.join(repo, 'vendor/lib/cache.ts'), 'export const c = 1;\n');
        expect((await repositoryFiles(repo, ['**/*.ts'])).sort()).toEqual(['src/a.ts', 'src/new.ts', 'vendor/lib/draft.ts', 'vendor/lib/lib.ts']);
    }, 30_000);

    it('leaves out what the ignore patterns name', async () => {
        expect(await repositoryFiles(tree(true), ['**/*.ts'], ['src/**'])).toEqual([]);
    }, 20_000);

    it("lists a submodule's files, as git lists them", async () => {
        const lib = tmp('repository-files-lib-');
        fs.writeFileSync(path.join(lib, 'lib.ts'), 'export const l = 1;\n');
        git(lib, 'init', '-q');
        git(lib, 'add', '-A');
        git(lib, 'commit', '-qm', 'lib');
        const repo = tree(true);
        git(repo, 'submodule', '-q', 'add', lib, 'vendor/lib');
        expect((await repositoryFiles(repo, ['**/*.ts'])).sort()).toEqual(['src/a.ts', 'src/new.ts', 'vendor/lib/lib.ts']);
    }, 30_000);

    it('reads a project kept in a folder its enclosing repository ignores as a project of its own', async () => {
        const outer = tmp('repository-files-outer-');
        git(outer, 'init', '-q');
        fs.writeFileSync(path.join(outer, '.gitignore'), 'scratch/\n');
        const project = path.join(outer, 'scratch', 'project');
        fs.mkdirSync(path.join(project, 'src'), { recursive: true });
        fs.writeFileSync(path.join(project, 'src/a.ts'), 'export const a = 1;\n');
        expect(await repositoryFiles(project, ['**/*.ts'])).toEqual(['src/a.ts']);
    }, 20_000);
});
