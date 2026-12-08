/** What in a changed file can carry rows elsewhere: exports (CommonJS ones included) and calls into imports; never types. */
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { ANY, CALLS, carriersOf } from './carriers.js';

const carriers = (text: string) => carriersOf(ts.createSourceFile('a.ts', text, ts.ScriptTarget.Latest, true));

describe('carriers', () => {
    it('are the exports that run, with the helpers they use, and never a type', () => {
        const found = carriers('const helper = (s: string) => s.trim();\nexport type Label = { text: string };\nexport const tidy = (s: string) => helper(s);\n');
        expect([...found]).toEqual([['tidy', [3, 1]]]);
    });

    it.each([
        ['module.exports = { build };', 'module.exports'],
        ['exports.build = build;', 'exports.f'],
        ['module.exports.build = build;', 'module.exports.f'],
    ])('take a CommonJS export (%s) as one any importer may use', (line) => {
        const found = carriers(`function build(x) {\n  return { id: x };\n}\n${line}\n`);
        expect(found.get(ANY)).toEqual([4, 1, 2, 3]);
    });

    it('take code calling a module loaded with `import s = require()` as a call into an import', () => {
        expect(carriers("import s = require('./save');\ns.save([]);\n").get(CALLS)).toEqual([2]);
    });
});
