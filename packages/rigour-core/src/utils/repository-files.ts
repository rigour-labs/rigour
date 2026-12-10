/**
 * A repository's files that match a glob, its `.gitignore` respected and no linked folder ever walked.
 *
 * globby's `gitignore: true` finds the `.gitignore` files with a walk of its own that follows links whatever
 * `followSymbolicLinks` says, so a link back up the tree (or two) made that walk explode. In a git repository the list
 * is git's own (`git ls-files`: tracked and untracked files, ignored ones left out; git never enters a linked folder).
 * Outside one there is no `.gitignore` to honour, and the walk lists the files without following any linked folder.
 */
import { spawnSync } from 'child_process';
import micromatch from 'micromatch';
import { walkFiles } from './scanner.js';

const GIT_TIMEOUT_MS = 30_000;

export async function repositoryFiles(cwd: string, patterns: string[], ignore: string[] = []): Promise<string[]> {
    const listed = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
    if (listed.status === 0) return micromatch([...new Set(listed.stdout.split('\0').filter(Boolean))], patterns, { ignore });
    return walkFiles(patterns, { cwd, ignore });
}
