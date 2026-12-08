/**
 * One form for every file path the write contract keys a map or set by: absolute, with forward slashes and an upper-case
 * drive letter. TypeScript names a parsed file that way (`C:/repo/src/a.ts` on Windows), while Node's path functions
 * give back slashes; keyed by both, a file is not found where it is, and following it stops with nothing said.
 */
import path from 'path';

/** `path`, or `path.win32` / `path.posix` (tests run the Windows form on any system). */
type Paths = Pick<typeof path, 'resolve' | 'sep'>;

export function pathKey(file: string, paths: Paths = path): string {
    return paths.resolve(file).split(paths.sep).join('/').replace(/^[a-z]:/, drive => drive.toUpperCase());
}
