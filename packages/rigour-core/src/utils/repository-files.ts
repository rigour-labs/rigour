/**
 * A repository's files that match a glob, its `.gitignore` respected and no linked folder ever walked.
 *
 * globby's `gitignore: true` finds the `.gitignore` files with a walk of its own that follows links whatever
 * `followSymbolicLinks` says, and git's own listing of untracked files walks into a Windows junction: a link back up
 * the tree made either walk explode. So in a git repository the tracked files are git's list (`git ls-files --cached`,
 * submodules included, which reads the index and never the disk), and the untracked ones come from a walk that never
 * enters a linked folder, less what `git check-ignore` says the repository ignores, in one call. Outside a repository,
 * or in a folder the enclosing repository ignores, there is no `.gitignore` of its own to honour: the link-free walk alone.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import micromatch from 'micromatch';
import path from 'path';
import { walkFiles } from './scanner.js';

const GIT_TIMEOUT_MS = 30_000;
const MAX_BUFFER = 256 * 1024 * 1024;

function git(cwd: string, args: string[], input?: string) {
    return spawnSync('git', args, { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_BUFFER, windowsHide: true, ...(input !== undefined ? { input } : {}) });
}

const listOf = (output: string) => output.split('\0').filter(Boolean);

export async function repositoryFiles(cwd: string, patterns: string[], ignore: string[] = []): Promise<string[]> {
    const walk = (extra: string[] = []) => walkFiles(patterns, { cwd, ignore: [...ignore, ...extra] });
    const tracked = git(cwd, ['ls-files', '-z', '--cached', '--recurse-submodules']);
    if (tracked.status !== 0 || ignoredByEnclosingRepository(cwd)) return walk();
    const known = new Set(listOf(tracked.stdout));
    const untracked = (await walk(['**/.git/**'])).filter(file => !known.has(file));
    const ignored = untracked.length ? git(cwd, ['check-ignore', '-z', '--stdin'], untracked.join('\0')) : undefined;
    const dropped = new Set(ignored && ignored.status === 0 ? listOf(ignored.stdout) : []);
    return [...micromatch([...known], patterns, { ignore }), ...untracked.filter(file => !dropped.has(file))];
}

/** A folder inside a repository that ignores it (a project kept in an ignored folder): git lists none of its files. */
function ignoredByEnclosingRepository(cwd: string): boolean {
    const top = git(cwd, ['rev-parse', '--show-toplevel']);
    if (top.status !== 0) return false;
    const real = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
    const rel = path.relative(real(top.stdout.trim()), real(cwd)).split(path.sep).join('/');
    return rel !== '' && !rel.startsWith('..') && git(top.stdout.trim(), ['check-ignore', '-q', '--', `${rel}/`]).status === 0;
}
