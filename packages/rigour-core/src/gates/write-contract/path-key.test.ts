/**
 * Windows paths, checked on any system through path.win32: the key a path gets is the name TypeScript gives the same
 * file, so a module parsed from it is found in the import graph built from Node's paths. (Keyed by both forms, as
 * before, every cross-file follow on Windows found nothing and said nothing.)
 */
import path from 'path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { pathKey } from './path-key.js';

const parsedName = (file: string) => ts.createSourceFile(file, '', ts.ScriptTarget.Latest, true).fileName;

describe('a path key', () => {
    it.each([
        ['back slashes', 'C:\\repo\\src\\a.ts', 'C:/repo/src/a.ts'],
        ['forward slashes', 'C:/repo/src/a.ts', 'C:/repo/src/a.ts'],
        ['mixed slashes', 'C:\\repo/src\\a.ts', 'C:/repo/src/a.ts'],
        ['a lower-case drive', 'c:\\repo\\src\\a.ts', 'C:/repo/src/a.ts'],
        ['dot segments', 'C:\\repo\\src\\..\\lib\\.\\a.ts', 'C:/repo/lib/a.ts'],
    ])('on Windows, with %s, is one form', (_, file, key) => {
        expect(pathKey(file, path.win32)).toBe(key);
    });

    it('on Windows, is the name TypeScript gives the file it parses from a path joined by Node', () => {
        const joined = path.win32.join('C:\\repo', 'src', 'a.ts');
        expect(joined).toBe('C:\\repo\\src\\a.ts');
        expect(pathKey(joined, path.win32)).toBe(parsedName(pathKey(joined, path.win32)));
        expect(pathKey(joined, path.win32)).toBe(parsedName(joined));
    });

    it('elsewhere, is the absolute path as it is', () => {
        expect(pathKey('/repo/src/../lib/a.ts', path.posix)).toBe('/repo/lib/a.ts');
        expect(pathKey('/repo/lib/a.ts', path.posix)).toBe(parsedName('/repo/lib/a.ts'));
    });
});
