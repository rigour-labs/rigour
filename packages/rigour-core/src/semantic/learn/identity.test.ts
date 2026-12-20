import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { forEachNode } from '../ast.js';
import { analyzeFiles } from '../engine.js';
import { programBatches } from '../program.js';
import { compileLearnedRule } from './compile.js';
import { calleeDeclarationOf, isInvocation, isLegacyDeclarationKey, legacyDeclarationKey, type Invocation } from './identity.js';
import type { LearnedRule } from './types.js';

let dir: string | undefined;
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = undefined; });

const REQUEST = 'export interface Options { timeout?: number }\nexport function request(url: string, o?: Options): void { void url; void o; }\n';

/**
 * A checkout at `app/` and two sibling packages outside it, both with a `request` in an `index.ts`, plus types that
 * reach every program on their own (`@types/*`): one by its package name, one through a nameless dist package.json.
 */
const FILES: Record<string, string> = {
    'libs/alpha/package.json': JSON.stringify({ name: 'alpha' }),
    'libs/alpha/index.ts': REQUEST,
    'libs/beta/package.json': JSON.stringify({ name: '@acme/beta' }),
    'libs/beta/index.ts': REQUEST,
    'app/node_modules/@types/delta/package.json': JSON.stringify({ name: '@types/delta', types: 'index.d.ts' }),
    'app/node_modules/@types/delta/index.d.ts': 'declare function deltaRequest(url: string): void;\n',
    'app/node_modules/@types/gamma/package.json': JSON.stringify({ name: '@types/gamma', types: 'dist/index.d.ts' }),
    'app/node_modules/@types/gamma/dist/package.json': JSON.stringify({ type: 'module' }),
    'app/node_modules/@types/gamma/dist/index.d.ts': 'declare function gammaRequest(url: string): void;\n',
    'app/main.ts': [
        "import { request as alpha } from '../libs/alpha/index';",
        "import { request as beta } from '../libs/beta/index';",
        "alpha('a', {});",
        "beta('b', {});",
        "deltaRequest('d');",
        "gammaRequest('g');",
        "parseInt('1');",
        '',
    ].join('\n'),
};

function write(files: Record<string, string>): string {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'learned-identity-'));
    for (const [name, body] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), body);
    }
    return dir;
}

function declarationKeys(root: string): string[] {
    const [program] = [...programBatches([path.join(root, 'main.ts')], { strict: true, noEmit: true, typeRoots: [path.join(root, 'node_modules/@types')] })];
    const checker = program.getTypeChecker();
    const found: Invocation[] = [];
    forEachNode(program.getSourceFile(path.join(root, 'main.ts'))!, node => { if (isInvocation(node)) found.push(node); });
    return found.map(call => calleeDeclarationOf(checker, root, call) ?? '?');
}

describe('a library declaration\'s key', () => {
    it('names its package and the path inside it, so same-named files in two packages are two APIs', () => {
        const root = path.join(write(FILES), 'app');
        expect(declarationKeys(root)).toEqual([
            'lib:alpha/index.ts#request',
            'lib:@acme/beta/index.ts#request',
            'lib:delta/index.d.ts#deltaRequest', // @types/ left off: the API is delta's
            'lib:gamma/dist/index.d.ts#gammaRequest', // a package.json without a name is not the package
            'lib:lib.es5.d.ts#parseInt', // TypeScript's own lib files stay as they were
        ]);
    });

    it('reads back in the form rules were saved with before, and tells the two forms apart', () => {
        expect(legacyDeclarationKey('lib:alpha/index.d.ts#request')).toBe('lib:index.d.ts#request');
        expect(legacyDeclarationKey('lib:@scope/pkg/dist/fetch.d.ts#Client.send')).toBe('lib:fetch.d.ts#Client.send');
        expect(legacyDeclarationKey('src/http.ts#HttpDeps.fetch')).toBe('src/http.ts#HttpDeps.fetch');
        expect([isLegacyDeclarationKey('lib:index.d.ts#request'), isLegacyDeclarationKey('lib:alpha/index.d.ts#request'), isLegacyDeclarationKey('src/a.ts#f')]).toEqual([true, false, false]);
    });
});

describe('a learned rule keyed on a library declaration', () => {
    const rule = (key: string): LearnedRule => ({
        id: 'require-option-timeout-12345678', version: 1,
        pattern: { template: 'require-option', callee: { level: 'declaration', key }, argIndex: 1, property: 'timeout' },
        message: 'request() is missing `timeout`; a fix in src/fixed.ts added it to the same call.', severity: 'medium',
        source: { file: 'src/fixed.ts', function: 'fixed' },
        validation: { firesBefore: 1, firesAfter: 0, maxHits: 3, repoHits: [] },
    });
    const firesOn = (root: string, key: string) => analyzeFiles(root, ['main.ts'], { rules: [compileLearnedRule(rule(key))] }).map(f => f.line);

    it('fires on its own package\'s calls only, never on another package\'s same-named API', () => {
        const root = path.join(write(FILES), 'app');
        expect(firesOn(root, 'lib:alpha/index.ts#request')).toEqual([3]);
        expect(firesOn(root, 'lib:@acme/beta/index.ts#request')).toEqual([4]);
    });

    it('still fires where it always did when it was saved with the old key form', () => {
        const root = path.join(write(FILES), 'app');
        expect(firesOn(root, 'lib:index.ts#request')).toEqual([3, 4]);
    });
});
