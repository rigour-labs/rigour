import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lockedPackages } from './lockfile-packages.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lockfile-packages-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const write = (file: string, text: string) => fs.writeFileSync(path.join(dir, file), text);
const names = () => [...lockedPackages(dir)].sort();

describe('the packages a lockfile installs', () => {
    it('reads npm v3 packages (nested too) and v1 dependencies', () => {
        write('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/a': {}, 'node_modules/@s/b': {}, 'node_modules/@s/b/node_modules/c': {}, 'packages/app': {} } }));
        expect(names()).toEqual(['@s/b', 'a', 'c']);
        write('package-lock.json', JSON.stringify({ lockfileVersion: 1, dependencies: { a: { dependencies: { d: {} } }, '@s/e': {} } }));
        expect(names()).toEqual(['@s/e', 'a', 'd']);
    });

    it('reads pnpm v5, v6 and v9 keys and the importers', () => {
        write('pnpm-lock.yaml', [
            "lockfileVersion: '9.0'",
            'importers:',
            '  .:',
            '    dependencies:',
            '      direct:',
            '        specifier: ^1.0.0',
            '        version: 1.0.0',
            'packages:',
            '  a@1.0.0:',
            '    resolution: {integrity: sha512-x}',
            "  '@s/b@2.0.0':",
            '    resolution: {integrity: sha512-x}',
            'snapshots:',
            '  c@3.0.0(a@1.0.0):',
            '    dependencies: {}',
            '  /d@4.0.0:',
            '    dependencies: {}',
            '  /e/5.0.0:',
            '    dependencies: {}',
            '  /@s/f/6.0.0:',
            '    dependencies: {}',
            '',
        ].join('\n'));
        expect(names()).toEqual(['@s/b', '@s/f', 'a', 'c', 'd', 'direct', 'e']);
    });

    it('reads yarn classic and berry entries, never berry\'s metadata', () => {
        write('yarn.lock', '# yarn lockfile v1\n\n"@s/a@^1.0.0", "@s/a@^1.1.0":\n  version "1.1.0"\n\nb@^2.0.0:\n  version "2.0.0"\n');
        expect(names()).toEqual(['@s/a', 'b']);
        write('yarn.lock', '__metadata:\n  version: 8\n\n"c@npm:^1.0.0, c@npm:^1.2.0":\n  version: 1.2.0\n\n"d@patch:d@npm%3A1.0.0#~/.yarn/patches/d.patch":\n  version: 1.0.0\n');
        expect(names()).toEqual(['c', 'd']);
    });

    it('is empty when there is no lockfile or it cannot be read', () => {
        expect(names()).toEqual([]);
        write('package-lock.json', '{not json');
        write('pnpm-lock.yaml', ': : :\n  - [');
        expect(names()).toEqual([]);
    });
});
