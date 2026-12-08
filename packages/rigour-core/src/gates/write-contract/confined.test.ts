/** Whether a file is inside the repository, by one form of path on both sides, whatever form each was given in. */
import path from 'path';
import { describe, expect, it } from 'vitest';
import { within } from './confined.js';

describe('within the repository', () => {
    const win = (root: string, file: string) => within(root, file, path.win32, 'win32');

    it('on Windows, whatever the separators, the drive letter case, or a root git gave with forward slashes', () => {
        expect(win('C:/Users/runneradmin/repo', 'C:\\Users\\runneradmin\\repo\\supabase\\migrations\\a.sql')).toBe(true);
        expect(win('c:\\users\\RunnerAdmin\\Repo', 'C:\\Users\\runneradmin\\repo\\src\\a.ts')).toBe(true);
        expect(win('C:\\repo\\', 'c:/repo/shared/a.sql')).toBe(true);
    });

    it('on Windows, never outside it: a sibling with the same prefix, another drive, the root itself', () => {
        expect(win('C:/repo', 'C:\\repo-other\\a.sql')).toBe(false);
        expect(win('C:/repo', 'D:\\repo\\a.sql')).toBe(false);
        expect(win('C:/repo', 'C:\\secret.sql')).toBe(false);
        expect(win('C:/repo', 'C:\\repo')).toBe(false);
    });

    it('elsewhere, case counts', () => {
        expect(within('/home/a/repo', '/home/a/repo/src/a.ts', path.posix, 'linux')).toBe(true);
        expect(within('/home/a/repo', '/home/a/Repo/src/a.ts', path.posix, 'linux')).toBe(false);
        expect(within('/home/a/repo', '/home/a/repo2/a.ts', path.posix, 'linux')).toBe(false);
    });
});
