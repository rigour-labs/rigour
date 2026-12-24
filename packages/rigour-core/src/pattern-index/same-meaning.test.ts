import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existingCodeForEdit } from '../brief/existing-code.js';
import { assessPattern } from './assess.js';
import { originalOf } from './copies.js';
import { patternsOf } from './declarations.js';
import { savePatternIndex, getDefaultIndexPath } from './index-store.js';
import { PatternIndexer } from './indexer.js';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'same-meaning-')); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
};
/** What is not the same of the last function in each of two files; undefined when the bodies are not even alike. */
const differs = (one: [string, string], other: [string, string]) => {
    write(...one);
    write(...other);
    const last = ([file, text]: [string, string]) => patternsOf(path.join(root, file), text, root).filter(p => p.shapeHash).pop()!;
    return originalOf(root, last(one), { text: one[1] }, [last(other)], () => true)?.differs;
};
const twice = (file: string, text: (part: string) => string, a: string, b: string) => {
    const other = file.replace('one/', 'two/');
    return [differs([file, text(a)], [other, text(a)]), differs([file, text(a)], [other, text(b)])];
};

const LIST = (list: string) => `const zeroDecimal = [${list}];\n\nexport function toSmallest(amount: number, currency: string): number {\n    if (zeroDecimal.includes(currency.toUpperCase())) {\n        return amount;\n    }\n    return Math.round(amount * 100);\n}\n`;
const users = (limit: string) => `export function listUsers(db, limit = ${limit}) {\n  const rows = db.query('users');\n  const first = rows.slice(0, limit);\n  if (first.length === 0) { return []; }\n  return first.map(r => r.name);\n}\n`;
const sum = (type: string) => `package one\n\nfunc Sum(xs []${type}) (total ${type}) {\n\tfor _, x := range xs {\n\t\tif x > 0 {\n\t\t\ttotal += x\n\t\t} else {\n\t\t\ttotal -= x\n\t\t}\n\t}\n\treturn total\n}\n`;
const cap = (limit: string) => `LIMIT = ${limit}\n\n\ndef cap(values):\n    out = []\n    for v in values:\n        if v > LIMIT:\n            out.append(LIMIT)\n        else:\n            out.append(v)\n    return out\n`;
const service = (version: string) => `export class Service {\n    private readonly version: Version;\n    constructor(private key: Record<string, string>) {\n        this.version = Version.${version};\n    }\n    open(user: string) {\n        const client = new Client(this.version, { retries: 3 });\n        client.login(user, this.key[user]);\n        client.on('error', e => console.error(e));\n        return client;\n    }\n}\n`;
const card = (from: string) => `import { schema } from '${from}';\n\nexport function parseCard(input: unknown) {\n    const parsed = schema.safeParse(input);\n    if (!parsed.success) {\n        throw new Error(parsed.error.message, { cause: input });\n    }\n    return { ...parsed.data, checked: true };\n}\n`;
const money = (scale: string) => `class Money\n  SCALE = ${scale}\n\n  def format(cents)\n    whole = cents.abs\n    rest = (whole % SCALE).to_s.rjust(2, "0")\n    return "-#{whole / SCALE}.#{rest}" if cents < 0\n    "#{whole / SCALE}.#{rest}"\n  end\nend\n`;
const php = (rate: string) => `<?php\nclass Tax\n{\n    private const RATE = ${rate};\n\n    public function on(array $lines): float\n    {\n        $sum = 0.0;\n        foreach ($lines as $line) {\n            $sum += $line->price * self::RATE;\n        }\n        return round($sum, 2);\n    }\n}\n`;

describe('two functions with one body', () => {
    it.each([
        ['a list the file keeps', 'one/a.ts', LIST, '"BTC", "JPY"', '"ISK", "HUF"', ['zeroDecimal']],
        ['a default', 'one/a.js', users, '10', '5000', ['what it takes or returns']],
        ['a type', 'one/a.go', sum, 'int', 'float64', ['what it takes or returns']],
        ['a constant in Python', 'one/a.py', cap, '1', '100', ['LIMIT']],
        ['what a constructor gives a field', 'one/a.ts', service, 'V2013', 'V2016', ['version']],
        ['the module a name is imported from', 'one/a.ts', card, '@acme/schema', '@acme/other', ['schema']],
        ["a class's constant in Ruby", 'one/a.rb', money, '100', '1000', ['SCALE']],
        ["a class's constant in PHP", 'one/a.php', php, '0.2', '0.21', ['RATE']],
    ])('are the same when %s is, and not when it is not', (_what, file, text, a, b, names) => {
        expect(twice(file, text, a, b)).toEqual([[], names]);
    });

    it('a relative import is another module in another folder, and the same one from beside it', () => {
        expect(differs(['one/a.ts', card('./zod')], ['two/a.ts', card('./zod')])).toEqual(['schema']);
        expect(differs(['one/a.ts', card('./zod')], ['two/a.ts', card('../one/zod.js')])).toEqual([]);
    });

    it('a helper beside each counts as what it does, under any variable names', () => {
        const withHelper = (by: string) => `const scale = (n: number) => n * ${by};\nexport function area(w: number, h: number) {\n    const wide = scale(w);\n    const high = scale(h);\n    if (wide < 0 || high < 0) throw new Error('negative');\n    return Math.round(wide * high);\n}\n`;
        expect(twice('one/a.ts', withHelper, '2', '3')).toEqual([[], ['scale']]);
        expect(differs(['one/a.ts', withHelper('2')], ['two/a.ts', withHelper('2').replaceAll('wide', 'x').replaceAll('high', 'y').replaceAll('w:', 'w:')])).toEqual([]);
    });

    it("a Go name neither file declares is its own package's, unless Go gives it", () => {
        const clamp = (limit: string) => `package p\n\nfunc Clamp(xs []int) []int {\n\tout := make([]int, 0, len(xs))\n\tfor _, x := range xs {\n\t\tif x < ${limit} {\n\t\t\tout = append(out, x)\n\t\t}\n\t}\n\treturn out\n}\n`;
        expect(differs(['one/a.go', clamp('maxItems')], ['two/a.go', clamp('maxItems')])).toEqual(['maxItems']);
        expect(differs(['one/a.go', clamp('maxItems')], ['one/b.go', clamp('maxItems')])).toEqual([]);
        expect(differs(['one/a.go', clamp('len(xs)')], ['two/a.go', clamp('len(xs)')])).toEqual([]);
    });
});

describe('an agent about to write one', () => {
    beforeEach(async () => {
        write('src/btc/currency.ts', LIST('"BTC", "JPY"'));
        await savePatternIndex(await new PatternIndexer(root, { useEmbeddings: false }).buildIndex(), getDefaultIndexPath(root));
    });

    it('is told to use it when it is the same, and only that it looks alike, and why, when it is not', async () => {
        const index = await new PatternIndexer(root, { useEmbeddings: false }).buildIndex();
        const ask = (code: string) => assessPattern(root, index, { name: 'toSmallest', file: 'src/new/currency.ts', code });
        const say = (text: string) => existingCodeForEdit(root, 'src/new/currency.ts', text)!.item.text;
        expect(say(LIST('"BTC", "JPY"'))).toContain('Use that one instead of a second copy');
        expect((await ask(LIST('"BTC", "JPY"'))).action).toBe('BLOCK');
        const other = say(LIST('"ISK", "HUF"'));
        expect(other).toContain('nearly the same code; `zeroDecimal` is not the same there');
        expect(other).not.toContain('Use that one');
        expect(await ask(LIST('"ISK", "HUF"'))).toMatchObject({ action: 'WARN', suggestion: expect.stringContaining('`zeroDecimal` is not the same there') });
    });

    it('a piece of a file is read with the rest of it: what the file declares counts, what it lacks is not held against it', () => {
        const piece = LIST('').split('\n\n')[1];
        write('src/new/currency.ts', 'const zeroDecimal = ["ISK"];\n');
        expect(existingCodeForEdit(root, 'src/new/currency.ts', piece)!.item.text).toContain('nearly the same code');
        write('src/new/currency.ts', '// nothing yet\n');
        expect(existingCodeForEdit(root, 'src/new/currency.ts', piece)!.item.text).toContain('Use that one');
    });
});
