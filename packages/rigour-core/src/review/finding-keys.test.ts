/**
 * Each check's dismissal keys, end to end: the check's own findings, split and identified as a review does it
 * (changed-lines.ts, finding-identity.ts), keep their keys when lines are added above them, and when the counts and
 * percentages in their messages change.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Failure } from '../types/index.js';
import { ASTGate } from '../gates/ast.js';
import { HallucinatedImportsGate } from '../gates/hallucinated-imports/index.js';
import { PhantomApisGate } from '../gates/phantom-apis.js';
import { PromiseSafetyGate } from '../gates/promise-safety.js';
import { SemanticBugsGate } from '../gates/semantic-bugs.js';
import { splitByChangedLines } from './changed-lines.js';
import { identifyFindings } from './finding-identity.js';
import { dismissFinding, findingKey, quietSplit } from './quiet.js';

let cwd: string;
beforeEach(() => { cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'finding-keys-')); });
afterEach(() => { fs.rmSync(cwd, { recursive: true, force: true }); });

function write(rel: string, body: string): void {
    fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
    fs.writeFileSync(path.join(cwd, rel), body);
}

/** The findings as a review of a change to every line of their files reports them. */
function reviewed(failures: Failure[]): Failure[] {
    const changed: Record<string, Set<number>> = {};
    for (const file of new Set(failures.flatMap(f => f.files ?? []))) {
        const count = fs.readFileSync(path.join(cwd, file), 'utf8').split('\n').length;
        changed[file] = new Set(Array.from({ length: count }, (_, i) => i + 1));
    }
    const split = splitByChangedLines(failures, changed);
    return identifyFindings(cwd, [...split.findings, ...split.fileFindings]);
}

const keysOf = (failures: Failure[]) => reviewed(failures).map(findingKey).sort();

/** Keys before and after `prefix` is put above every line of `file`. */
async function acrossEdit(file: string, body: string, run: () => Promise<Failure[]>, prefix: string): Promise<{ before: string[]; after: string[]; moved: Failure[] }> {
    write(file, body);
    const before = keysOf(await run());
    write(file, prefix + body);
    const moved = await run();
    return { before, after: keysOf(moved), moved };
}

describe('a dismissal survives edits above the finding', () => {
    it('hallucinated-imports: keyed on the specifier, so the audit\'s case stays dismissed after two comment lines', async () => {
        write('package.json', JSON.stringify({ name: 'app', dependencies: {} }));
        const run = () => new HallucinatedImportsGate().run({ cwd });
        write('src/b.ts', "import { sign } from 'webhook-signer-pro';\nexport const s = sign;\n");
        const [finding] = reviewed(await run());
        expect(finding.details).toContain("webhook-signer-pro");
        expect(dismissFinding(cwd, findingKey(finding), 'vendored package')).toBe(true);

        write('src/b.ts', "// first\n// second\nimport { sign } from 'webhook-signer-pro';\nexport const s = sign;\n");
        const moved = reviewed(await run());
        expect(moved[0].line).toBe(3);
        expect(moved.map(findingKey)).toEqual([findingKey(finding)]);
        const quiet = quietSplit(cwd, moved);
        expect([quiet.speaking.length, quiet.dismissed]).toEqual([0, 1]);
    });

    it('promise-safety: each violation keyed on its own code, never its line', async () => {
        const body = "export function a(p: Promise<number>) {\n  p.then(n => n + 1);\n}\nexport function b(q: Promise<string>) {\n  q.then(s => s.trim());\n}\n";
        const { before, after, moved } = await acrossEdit('src/p.ts', body, () => new PromiseSafetyGate().run({ cwd }), '// one\n// two\n// three\n');
        expect(reviewed(moved)).toHaveLength(2);
        expect(after).toEqual(before);
    });

    it('phantom-apis: keyed on the API that does not exist, never its line', async () => {
        const body = "import fs from 'fs';\nexport const data = fs.readFileAsync('test.txt');\n";
        const { before, after } = await acrossEdit('src/u.ts', body, () => new PhantomApisGate().run({ cwd }), '// above\n');
        expect(before).toHaveLength(1);
        expect(after).toEqual(before);
    });

    it('ast: two `var`s and a prototype access keep their keys, and the two `var`s in one file stay two findings', async () => {
        const body = "export function f(o: any) {\n  var a = 1;\n  var b = 2;\n  o.__proto__ = a + b;\n}\n";
        const run = () => new ASTGate({ staleness: { enabled: true } } as any).run({ cwd });
        const { before, after } = await acrossEdit('src/v.ts', body, run, '// x\n// y\n');
        expect(before.length).toBeGreaterThanOrEqual(3);
        expect(new Set(before).size).toBe(before.length);
        expect(after).toEqual(before);
    });

    it('semantic-bugs: keyed on the rule, the function and the code, never the line', async () => {
        const body = "export async function notify(endpoint: string, signature: string) {\n  return fetch(endpoint, { method: 'POST', headers: { 'x-hook-signature': signature } });\n}\n";
        const { before, after } = await acrossEdit('src/notify.ts', body, () => new SemanticBugsGate().run({ cwd }), '// a\n// b\n');
        expect(before).toHaveLength(1);
        expect(after).toEqual(before);
    });
});

describe('a dismissal survives a count that changes', () => {
    it('complexity: keyed on the function, not its complexity', async () => {
        const branches = (n: number) => Array.from({ length: n }, (_, i) => `  if (x === ${i}) return ${i};`).join('\n');
        const run = () => new ASTGate({ ast: { complexity: 3 } } as any).run({ cwd });
        write('src/c.ts', `export function decide(x: number) {\n${branches(4)}\n  return -1;\n}\n`);
        const four = (await run()).filter(f => f.id === 'AST_COMPLEXITY');
        write('src/c.ts', `// moved\nexport function decide(x: number) {\n${branches(7)}\n  return -1;\n}\n`);
        const seven = (await run()).filter(f => f.id === 'AST_COMPLEXITY');
        expect(four).toHaveLength(1);
        expect(seven[0].details).not.toBe(four[0].details);
        expect(keysOf(seven)).toEqual(keysOf(four));
    });
});
