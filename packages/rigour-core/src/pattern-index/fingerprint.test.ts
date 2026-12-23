import { describe, expect, it } from 'vitest';
import { patternsOf } from './declarations.js';

/** The hashes of the one function a file of this name declares. */
const hashes = (file: string, text: string) => {
    const { bodyHash, shapeHash } = patternsOf(`/repo/${file}`, text, '/repo').find(p => p.type === 'function' || p.type === 'method')!;
    return { bodyHash, shapeHash };
};

const TS = `function total(lines: Line[], rate: number) {
    let sum = 0;
    for (const line of lines) {
        if (line.active) sum += line.price * rate;
    }
    return { sum, label: 'Total', ratio: sum / rate, };
}`;

describe('what a body is, apart from how it is written', () => {
    it('its own name, comments, layout, quotes, semicolons and trailing commas change nothing', () => {
        const rewritten = TS.replace('total(', 'grandTotal(').replaceAll(';', '').replaceAll("'", '"').replace('rate, }', 'rate }').replace('let sum', '/* a sum */ let   sum /* here */').replace('\n    for', '\n\n\n  for');
        expect(hashes('a.ts', rewritten)).toEqual(hashes('a.ts', TS));
    });

    it('renamed variables change the first hash only; a field, a literal, a call or the order of its parameters changes both', () => {
        const renamed = TS.replace(/\blines\b/g, 'rows').replace(/\bline\b/g, 'row').replace(/\bsum\b/g, 'acc').replace('{ acc,', '{ sum: acc,').replace(/\brate\b/g, 'factor');
        expect(hashes('a.ts', renamed.replace('{ sum: acc,', '{ acc,')).shapeHash).not.toBe(hashes('a.ts', TS).shapeHash); // `{ sum }` is a field's name too
        const plain = TS.replace('{ sum,', '{ sum: sum,');
        expect(hashes('a.ts', renamed).bodyHash).not.toBe(hashes('a.ts', plain).bodyHash);
        expect(hashes('a.ts', renamed).shapeHash).toBe(hashes('a.ts', plain).shapeHash);
        for (const other of [TS.replace('.price', '.cost'), TS.replace("'Total'", "'Sum'"), TS.replace('= 0', '= 1'), TS.replace('lines: Line[], rate: number', 'rate: number, lines: Line[]')]) {
            expect(hashes('a.ts', other).shapeHash, other).not.toBe(hashes('a.ts', TS).shapeHash);
        }
    });

    it('a method that hands on to another of the same name is not one that calls itself', () => {
        const cut = (inner: string) => `class A { trim(text: string) { const kept = ${inner}.trim(text, this.left, this.right, this.both); this.count++; log(kept, text); return kept.length > 0 ? kept : this.empty; } }`;
        expect(hashes('a.ts', cut('this.first')).shapeHash).not.toBe(hashes('a.ts', cut('this.second')).shapeHash);
        expect(hashes('a.ts', cut('this')).shapeHash).toBe(hashes('a.ts', cut('this').replaceAll('trim', 'strip')).shapeHash);
        expect(hashes('a.ts', cut('this.first')).shapeHash).not.toBe(hashes('a.ts', cut('this.first').replaceAll('trim', 'strip')).shapeHash);
    });

    it.each([
        ['a.ts', "'${sum}'", '`${sum}`'],
        ['a.php', "'$sum'", '"$sum"'],
        ['a.rb', "'#{sum}'", '"#{sum}"'],
        ['a.py', "'{sum}'", "f'{sum}'"],
    ])('in %s, a string that only looks like code is not the one that is', (file, words, code) => {
        const body: Record<string, string> = {
            'a.ts': 'function count(rows) { let sum = 0; for (const row of rows) { sum += row.price * row.count; } log(sum); return S; }',
            'a.php': '<?php function f($rows) { $sum = 0; foreach ($rows as $row) { $sum += $row->price * $row->count; } save($sum); return S; }',
            'a.rb': 'def count(rows)\n  sum = 0\n  rows.each { |row| sum += row.price * row.count }\n  save(sum, at: now)\n  puts S\nend\n',
            'a.py': 'def count(rows):\n    sum = 0\n    for row in rows:\n        sum += row.price * row.count\n    save(sum, now)\n    return S\n',
        };
        const [said, held] = [words, code].map(text => hashes(file, body[file].replace('S', () => text)));
        expect(said.bodyHash).toBeDefined();
        expect(said.bodyHash).not.toBe(held.bodyHash);
        expect(said.shapeHash).not.toBe(held.shapeHash);
    });

    it('a body too small to mean anything has none', () => {
        for (const small of ['function get() { return this.value; }', 'function add(a, b) { return api.add(a, b, { retry: true }); }', 'function noop() {}']) {
            expect(hashes('a.js', small), small).toEqual({ bodyHash: undefined, shapeHash: undefined });
        }
    });

    it.each([
        ['a.py', 'def run(self, V1, *, flag=None):\n    """Said."""\n    V2 = [x for x in V1 if x.ok]\n    for i, V3 in enumerate(V2):\n        with open(V3.path) as V4:\n            log(f"{V3} {i}", mode=flag)\n            V4.write(V3.text)\n    return V2\n'],
        ['a.rb', 'def run(V1)\n  V2 = V1.map { |V3| V3.price * 2 }\n  V2.each do |V4|\n    puts "#{V4} of #{V2.size}", kind: :sum\n  end\n  V2.sum / V1.size\nend\n'],
        ['a.go', 'package a\nfunc (s *Store) f(V1 []int, err error) (int, error) {\n\tV2, err := s.open(V1)\n\tfor i, V3 := range V2 {\n\t\ts.total += V3 * i\n\t}\n\tvar V4 = Row{Count: len(V2)}\n\treturn V4.Count, err\n}\n'],
        ['a.php', '<?php function f(array $V1) { $V2 = 0; foreach ($V1 as $V3) { $V2 += $V3->price * $this->rate; } return "sum: {$V2}" . $V2 . count($V1); }'],
        ['A.java', 'class A { int f(List<Row> V1, int max) { int V2 = 0; for (Row V3 : V1) { V2 += V3.price(); } V1.forEach(V4 -> log(V4, max)); return Math.min(V2, max); } }'],
        ['a.cs', 'class A { int F(List<Row> V1, int max) { var V2 = 0; foreach (var V3 in V1) { V2 += V3.Price; } Log($"sum {V2}", level: max); return Math.Min(V2, max); } }'],
        ['a.kt', 'fun f(V1: List<Row>, max: Int): Int { var V2 = 0\n for (V3 in V1) { V2 += V3.price }\n V1.forEach { V4 -> log("$V4 of ${V2}", max) }\n return minOf(V2, max) }'],
        ['a.rs', 'fn f(V1: &[Row], max: i64) -> i64 { let mut V2 = 0; for V3 in V1 { V2 += V3.price; } let V4: Vec<i64> = V1.iter().map(|r| r.price * max).collect(); V2.min(max) + V4.len() as i64 }'],
    ])('numbers the variables of %s, whatever they are called', (file, text) => {
        const as = (...names: string[]) => hashes(file, text.replace(/V(\d)/g, (_, n) => names[Number(n) - 1]));
        const one = as('rows', 'total', 'row', 'entry');
        const other = as('items', 'sum', 'item', 'thing');
        expect(one.shapeHash).toBeDefined();
        expect(other.shapeHash).toBe(one.shapeHash);
        expect(other.bodyHash).not.toBe(one.bodyHash);
    });
});
