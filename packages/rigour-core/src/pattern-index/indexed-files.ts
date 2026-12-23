/**
 * Which files the pattern index holds: every code file git knows or would add, wherever it lives, except tests,
 * dependencies and build output. Outside a git repository the folder is walked instead, and the folders builds write
 * to are left out by name, since no .gitignore need say so.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import micromatch from 'micromatch';
import { isTestFile } from '../review/test-files.js';
import { directoriesAsGlobs, withDirectoryForms } from '../utils/glob-paths.js';
import { walkFiles } from '../utils/scanner.js';
import { slashed } from './declarations.js';
import type { PatternIndexConfig } from './types.js';

/** Other people's code and build output, which git tracks in some repositories. */
export const NOT_OURS = [
    '**/node_modules/**', '**/bower_components/**', '**/vendor/**', '**/third_party/**', '**/third-party/**', '**/dist/**', '**/.git/**', '**/.yarn/**',
    '**/venv/**', '**/.venv/**', '**/site-packages/**', '**/__pycache__/**', '**/*.min.js',
];
/** Folders a build writes to: left out where git does not say what is source. */
const BUILD_OUTPUT = ['**/build/**', '**/coverage/**', '**/target/**', '**/bin/**', '**/.*/**'];
/** A file past this is data or a bundle, not code anyone reuses, and takes seconds to read. */
const MAX_BYTES = 1024 * 1024;

type Selection = Pick<PatternIndexConfig, 'include' | 'exclude' | 'extensions' | 'indexTests'>;

/** The files git tracks or would add under `cwd` (or those of `only`), as it names them; undefined outside a repository. */
export function gitFiles(cwd: string, only: string[] = []): string[] | undefined {
    const listed = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z', ...(only.length ? ['--', ...only.map(f => `:(literal)${f}`)] : [])], { cwd, encoding: 'utf8', timeout: 20_000, maxBuffer: 256 * 1024 * 1024 });
    return listed.status === 0 ? [...new Set(listed.stdout.split('\0').filter(Boolean))] : undefined;
}

/** Whether a file git lists is one the index holds, by its path from the root. Made once per selection: compiling a glob costs more than matching it. */
export function indexedBy({ include, exclude, extensions, indexTests }: Selection): (file: string) => boolean {
    const any = (globs: string[]) => {
        const matchers = withDirectoryForms(globs).map(glob => micromatch.matcher(glob, { dot: true }));
        return (file: string) => matchers.some(matches => matches(file));
    };
    const included = include.length ? any(include) : () => true;
    const excluded = any(exclude);
    return file => extensions.includes(path.extname(file).toLowerCase()) && (indexTests || !isTestFile(file)) && included(file) && !excluded(file);
}

/** Of the given files, those that are the repository's own, as a full build would list them: not what git ignores or, outside a repository, what a build wrote. */
export function filesOfOurs(cwd: string, files: string[]): string[] {
    return gitFiles(cwd, files) ?? files.filter(file => !micromatch.isMatch(file, BUILD_OUTPUT, { dot: true }));
}

/** Every file the index holds, by its path from the root, in a steady order. */
export async function filesToIndex(cwd: string, selection: Selection): Promise<string[]> {
    const files = gitFiles(cwd) ?? await walked(cwd, selection);
    const indexed = indexedBy(selection);
    return files.filter(file => indexed(file) && isSource(path.join(cwd, file))).sort();
}

async function walked(cwd: string, { include, exclude, extensions }: Selection): Promise<string[]> {
    const patterns = include.length ? include : extensions.map(ext => `**/*${ext}`);
    const files = await walkFiles(directoriesAsGlobs(cwd, patterns), { cwd, absolute: true, ignore: withDirectoryForms([...exclude, ...BUILD_OUTPUT]), expandDirectories: false, gitignore: true });
    return files.map(file => slashed(path.relative(cwd, path.resolve(cwd, file))));
}

/** A real file of a size someone wrote: a link's target is indexed where it is, and one deleted but still tracked is gone. */
export function isSource(file: string): boolean {
    try {
        const stat = fs.lstatSync(file);
        return stat.isFile() && stat.size <= MAX_BYTES;
    } catch {
        return false;
    }
}
