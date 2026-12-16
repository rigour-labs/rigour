import { constants, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { defaultExec } from './reviewer/exec.js';
import { addDetachedWorktree, removeWorktree, removeWorktreeOnTermination } from './reviewer/throwaway-worktree.js';

const INSTALL_INPUT = /(^|\/)(package\.json|(?:pnpm-workspace|pnpm-lock)\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?|\.npmrc|\.yarnrc(?:\.yml)?|bunfig\.toml|\.?pnpmfile\.cjs)$|^(?:patches|\.yarn)\//;

export interface TypecheckOutput {
    exitCode?: number | null;
    timedOut?: boolean;
    stdout?: string;
    stderr?: string;
}

export async function withTypecheckBaseline<T>(cwd: string, base: string, projects: string[], run: (dir: string) => Promise<T>): Promise<T> {
    const diff = await defaultExec('git', ['diff', '--name-only', '-z', base, '--'], { cwd, timeoutMs: 30_000 });
    if (diff.exitCode !== 0 || diff.stdout.split('\0').some(file => INSTALL_INPUT.test(file))) {
        throw new Error('dependency inputs differ from the merge base or could not be checked');
    }
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'rigour-typecheck-'));
    const dir = path.join(temp, 'base');
    const unlisten = removeWorktreeOnTermination(cwd, dir);
    try {
        const problem = await addDetachedWorktree(cwd, dir, base, defaultExec);
        if (problem) throw new Error(problem);
        const root = await fs.realpath(cwd);
        const baseline = await fs.realpath(dir);
        for (const project of ['.', ...projects]) await copyModules(root, baseline, project);
        return await run(dir);
    } finally {
        unlisten();
        await removeWorktree(cwd, dir, defaultExec);
        await fs.rm(temp, { recursive: true, force: true });
    }
}

/** Keep installed binaries but let workspace links resolve inside the baseline, where edits cannot bleed into it. */
async function copyModules(root: string, baseline: string, project: string): Promise<void> {
    const relative = path.join(project, 'node_modules');
    let source: string;
    try {
        source = await fs.realpath(path.join(root, relative));
        if (!(await fs.stat(source)).isDirectory()) throw new Error('installed modules are not a directory');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
    }
    // Prepared worktrees can link their installed modules to the owning checkout.
    const installedRoot = path.resolve(source, ...relative.split(path.sep).map(() => '..'));
    if (path.join(installedRoot, relative) !== source) throw new Error('linked modules use a different workspace layout');
    const target = path.join(baseline, relative);
    const parent = path.dirname(target);
    try {
        const realParent = await fs.realpath(parent);
        if (path.relative(parent, realParent)) throw new Error('merge-base workspace is a filesystem alias');
        await fs.lstat(target);
        throw new Error('merge-base checkout already contains node_modules');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        if ((error as NodeJS.ErrnoException).path === parent) return; // workspace didn't exist in the base
    }
    await fs.cp(source, target, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
    for (const entry of await fs.readdir(target, { recursive: true, withFileTypes: true })) {
        if (!entry.isSymbolicLink()) continue;
        const link = path.join(entry.parentPath, entry.name);
        const original = path.join(installedRoot, path.relative(baseline, link));
        const destination = await fs.readlink(original);
        const mapped = path.relative(installedRoot, path.resolve(path.dirname(original), destination));
        if (path.isAbsolute(mapped) || mapped === '..' || mapped.startsWith('..' + path.sep)) {
            throw new Error('installed modules link outside the checkout');
        }
        if (!path.isAbsolute(destination)) continue;
        await fs.unlink(link);
        const stat = await fs.stat(original).catch(() => undefined);
        await fs.symlink(path.join(baseline, mapped), link, stat?.isDirectory() ? 'junction' : 'file');
    }
}

/** Compare recognizable TypeScript errors as a multiset, keeping their original output for new failures. */
export function compilerDiagnostics(result: TypecheckOutput, project: string, checkout: string): Map<string, string[]> | undefined {
    if (result.timedOut || (result.exitCode !== 1 && result.exitCode !== 2)) return undefined;
    const diagnostics = new Map<string, string[]>();
    const sources = new Map<string, string[]>();
    let previous: { key: string; lines: string[] } | undefined;
    const add = () => {
        if (!previous) return;
        const key = previous.key + previous.lines.slice(1).join('\n');
        const blocks = diagnostics.get(key) ?? [];
        blocks.push(previous.lines.join('\n'));
        diagnostics.set(key, blocks);
        previous = undefined;
    };
    for (const line of `${result.stdout ?? ''}\n${result.stderr ?? ''}`.split(/\r?\n/)) {
        const match = /^(.+)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(line);
        if (match) {
            add();
            const file = path.resolve(project, match[1]);
            const relative = path.relative(checkout, file);
            if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) return undefined;
            if (!sources.has(file)) {
                try {
                    sources.set(file, readFileSync(file, 'utf8').split(/\r?\n/));
                } catch {
                    return undefined;
                }
            }
            const sourceLine = sources.get(file)?.[Number(match[2]) - 1];
            if (sourceLine === undefined) return undefined;
            const key = JSON.stringify([path.relative(project, file).split(path.sep).join('/'), sourceLine.trim(), match[3], match[4], match[5]]);
            previous = { key, lines: [line] };
        } else if (runnerMessage(line)) {
            add();
        } else if (previous && /^\s+\S/.test(line)) {
            previous.lines.push(line);
        } else {
            add();
            // Only package-manager script banners and the usual exit summary are understood outside diagnostics.
            if (line.trim()) return undefined;
        }
    }
    add();
    return diagnostics.size ? diagnostics : undefined;
}

function runnerMessage(line: string): boolean {
    return /^(?:> |\$ |yarn run v)/.test(line) ||
        /^(?:\[ELIFECYCLE\]| ?ELIFECYCLE ?) Command failed with exit code [12]\.?$/.test(line) ||
        /^(?:\[WARN\]| WARN ) +Local package\.json exists, but node_modules missing, did you mean to install\?$/.test(line);
}
