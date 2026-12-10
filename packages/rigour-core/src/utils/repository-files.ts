/**
 * A repository's files that match a glob, its `.gitignore` respected and no linked folder ever walked.
 *
 * globby's `gitignore: true` finds the `.gitignore` files with a walk of its own that follows links whatever
 * `followSymbolicLinks` says, and git's own listing of untracked files walks into a Windows junction: a link back up
 * the tree made either walk explode. So in a git repository the tracked files are git's list (`git ls-files --cached`,
 * submodules included, which reads the index and never the disk), and the untracked ones come from a walk that never
 * enters a linked folder, less what `git check-ignore` says the repository (or the submodule holding them) ignores. A
 * check that fails lists none of them: an ignored file is never listed. Where git cannot list the folder (no git, not
 * a repository, or a folder the enclosing repository ignores), the link-free walk is read against the `.gitignore`
 * files found within a bounded depth, so a loop can never make that lookup endless.
 */
import { spawnSync } from 'child_process';
import { isGitIgnored } from 'globby';
import micromatch from 'micromatch';
import path from 'path';
import { walkFiles } from './scanner.js';

const GIT_TIMEOUT_MS = 30_000;
const MAX_BUFFER = 256 * 1024 * 1024;
/** How deep the `.gitignore` lookup goes where git cannot list the folder: a link loop ends there. */
const IGNORE_FILE_DEPTH = 10;

function git(cwd: string, args: string[], input?: string) {
    return spawnSync('git', args, { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_BUFFER, windowsHide: true, ...(input !== undefined ? { input } : {}) });
}

const listOf = (output: string) => output.split('\0').filter(Boolean);

export async function repositoryFiles(cwd: string, patterns: string[], ignore: string[] = []): Promise<string[]> {
    const walk = (extra: string[] = []) => walkFiles(patterns, { cwd, ignore: [...ignore, ...extra] });
    const tracked = git(cwd, ['ls-files', '-z', '--cached', '--recurse-submodules']);
    if (tracked.status !== 0 || ignoredByEnclosingRepository(cwd)) return withoutIgnored(cwd, await walk(['**/.git/**']), ignore);
    const known = new Set(listOf(tracked.stdout));
    const untracked = (await walk(['**/.git/**'])).filter(file => !known.has(file));
    return [...micromatch([...known], patterns, { ignore }), ...notIgnored(cwd, untracked)];
}

/**
 * The untracked files git does not ignore, each asked of the repository that holds it: a submodule's own, or this one.
 * A check that fails (a timeout, an error) keeps none of the files it was asked about.
 */
function notIgnored(cwd: string, untracked: string[]): string[] {
    if (!untracked.length) return [];
    const submodules = submodulePaths(cwd);
    const groups = new Map<string, string[]>();
    for (const file of untracked) {
        const owner = submodules.find(sub => file.startsWith(`${sub}/`)) ?? '';
        groups.set(owner, [...(groups.get(owner) ?? []), file]);
    }
    const kept: string[] = [];
    for (const [owner, files] of groups) {
        const inOwner = owner ? files.map(file => file.slice(owner.length + 1)) : files;
        const checked = git(owner ? path.join(cwd, owner) : cwd, ['check-ignore', '-z', '--stdin'], inOwner.join('\0'));
        if (checked.status !== 0 && checked.status !== 1) continue; // 1: none ignored; anything else: not known, so not listed
        const ignored = new Set(checked.status === 0 ? listOf(checked.stdout) : []);
        kept.push(...files.filter((file, i) => !ignored.has(inOwner[i])));
    }
    return kept;
}

/** The submodules' paths, relative to `cwd`: the index entries of mode 160000. */
function submodulePaths(cwd: string): string[] {
    const staged = git(cwd, ['ls-files', '-z', '-s']);
    if (staged.status !== 0) return [];
    return listOf(staged.stdout).filter(entry => entry.startsWith('160000 ')).map(entry => entry.slice(entry.indexOf('\t') + 1));
}

/** A folder inside a repository that ignores it (a project kept in an ignored folder): asked of git by its position, never by path. */
function ignoredByEnclosingRepository(cwd: string): boolean {
    const prefix = git(cwd, ['rev-parse', '--show-prefix']);
    const top = git(cwd, ['rev-parse', '--show-toplevel']);
    const position = prefix.status === 0 ? prefix.stdout.trim() : '';
    if (!position || top.status !== 0) return false;
    return git(top.stdout.trim(), ['check-ignore', '-q', '--', position]).status === 0;
}

/** Where git cannot list the folder: the walked files less those its `.gitignore` files (to a bounded depth) ignore. */
async function withoutIgnored(cwd: string, files: string[], ignore: string[]): Promise<string[]> {
    try {
        // globby 14 reads `deep` for its ignore-file lookup (ignore.js normalizeOptions); its types leave it out.
        const options = { cwd, deep: IGNORE_FILE_DEPTH, ignore: [...ignore, '**/node_modules/**', '**/.git/**'] } as Parameters<typeof isGitIgnored>[0];
        const ignored = await isGitIgnored(options);
        return files.filter(file => !ignored(path.join(cwd, file)));
    } catch {
        return files;
    }
}
