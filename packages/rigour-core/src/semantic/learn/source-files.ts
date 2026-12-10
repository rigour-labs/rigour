/**
 * Which files `rigour learn` reads as source: the fix's own files, and the repository's files a learned rule is tried on.
 */
import { globby } from 'globby';

/** A declaration file or a test: never where a learned rule is tried. */
export const NOT_SOURCE = /\.d\.[cm]?ts$|(?:^|\/)(?:__tests__|__mocks__|tests?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** The repository's source files a learned rule is tried on, each once. */
export async function sourceFiles(cwd: string): Promise<string[]> {
    const files = await globby('**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}', {
        // A linked folder (a workspace link, a loop back up the tree) is never walked: its files would be listed again.
        cwd, gitignore: true, followSymbolicLinks: false, ignore: ['**/node_modules/**', '**/dist/**', '**/build/**', '**/.next/**', '**/coverage/**'],
    });
    return files.filter(f => !NOT_SOURCE.test(f));
}
