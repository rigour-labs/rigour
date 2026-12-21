import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ASTGate } from './ast.js';
import { findingKey, mustFix } from '../review/quiet.js';

describe('ASTGate ignore behavior', () => {
    let testDir: string;

    beforeEach(() => {
        testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ast-gate-test-'));
    });

    afterEach(() => {
        fs.rmSync(testDir, { recursive: true, force: true });
    });

    it('keeps default ignores when context.ignore is an empty array', async () => {
        const gate = new ASTGate({
            ast: { max_params: 1 },
        } as any);

        fs.mkdirSync(path.join(testDir, 'node_modules', 'example'), { recursive: true });
        fs.writeFileSync(
            path.join(testDir, 'node_modules', 'example', 'bad.js'),
            'function fromDeps(a, b, c) { return a + b + c; }',
            'utf-8'
        );

        fs.mkdirSync(path.join(testDir, 'src'), { recursive: true });
        fs.writeFileSync(path.join(testDir, 'src', 'ok.js'), 'function ok(a) { return a; }', 'utf-8');

        const failures = await gate.run({
            cwd: testDir,
            ignore: [],
        });

        expect(failures).toHaveLength(0);
    });

    it('merges user ignore patterns with default ignores', async () => {
        const gate = new ASTGate({
            ast: { max_params: 1 },
        } as any);

        fs.mkdirSync(path.join(testDir, 'generated'), { recursive: true });
        fs.writeFileSync(
            path.join(testDir, 'generated', 'bad.js'),
            'function generated(a, b, c) { return a + b + c; }',
            'utf-8'
        );

        fs.mkdirSync(path.join(testDir, 'src'), { recursive: true });
        fs.writeFileSync(path.join(testDir, 'src', 'ok.js'), 'function ok(a) { return a; }', 'utf-8');

        const failures = await gate.run({
            cwd: testDir,
            ignore: ['generated/**'],
        });

        expect(failures).toHaveLength(0);
    });

    it('ignores generated studio-dist assets by default', async () => {
        const gate = new ASTGate({
            ast: { max_params: 1 },
        } as any);

        fs.mkdirSync(path.join(testDir, 'packages', 'rigour-cli', 'studio-dist', 'assets'), { recursive: true });
        fs.writeFileSync(
            path.join(testDir, 'packages', 'rigour-cli', 'studio-dist', 'assets', 'index.js'),
            'function fromBundle(a, b, c) { return a + b + c; }',
            'utf-8'
        );

        const failures = await gate.run({
            cwd: testDir,
            ignore: [],
        });

        expect(failures).toHaveLength(0);
    });

    it('ignores examples directory by default', async () => {
        const gate = new ASTGate({
            ast: { max_params: 1 },
        } as any);

        fs.mkdirSync(path.join(testDir, 'examples', 'demo', 'src'), { recursive: true });
        fs.writeFileSync(
            path.join(testDir, 'examples', 'demo', 'src', 'bad.js'),
            'function noisy(a, b, c) { return a + b + c; }',
            'utf-8'
        );

        const failures = await gate.run({
            cwd: testDir,
            ignore: [],
        });

        expect(failures).toHaveLength(0);
    });

    it('sets severity and provenance on AST violations', async () => {
        const gate = new ASTGate({
            ast: { max_params: 1 },
        } as any);

        fs.mkdirSync(path.join(testDir, 'src'), { recursive: true });
        fs.writeFileSync(
            path.join(testDir, 'src', 'bad.js'),
            'function tooMany(a, b, c) { return a + b + c; }',
            'utf-8'
        );

        const failures = await gate.run({ cwd: testDir, ignore: [] });
        const target = failures.find((failure) => failure.id === 'AST_MAX_PARAMS');

        expect(target).toBeDefined();
        expect(target?.severity).toBe('medium');
        expect(target?.provenance).toBe('traditional');
    });

    it('marks prototype pollution findings as security-critical', async () => {
        const gate = new ASTGate({
            ast: { max_params: 10 },
        } as any);

        fs.mkdirSync(path.join(testDir, 'src'), { recursive: true });
        fs.writeFileSync(
            path.join(testDir, 'src', 'pollute.js'),
            'const target = {}; target.__proto__ = {};',
            'utf-8'
        );

        const failures = await gate.run({ cwd: testDir, ignore: [] });
        const target = failures.find((failure) => failure.id === 'SECURITY_PROTOTYPE_POLLUTION');

        expect(target).toBeDefined();
        expect(target?.severity).toBe('critical');
        expect(target?.provenance).toBe('security');
        // A write through __proto__ is likely, not proven: no rule traces whether the key is attacker-controlled.
        expect(target?.certainty).toBe('likely');
        expect(mustFix(target!)).toBe(false);
    });

    it('reads a prototype access and the Object.assign copy idiom as possible, never a block', async () => {
        const gate = new ASTGate({ ast: { max_params: 10 } } as any);
        fs.mkdirSync(path.join(testDir, 'src'), { recursive: true });
        fs.writeFileSync(path.join(testDir, 'src', 'read.ts'), [
            "export const kind = (o: any) => o['constructor'].name;",
            "export const proto = (F: any) => F['prototype'];",
            'export const copy = (a: object, b: object) => Object.assign({}, a, b);',
            "export function setDeep(o: any) { o['constructor'].polluted = true; }",
        ].join('\n'), 'utf-8');
        const failures = (await gate.run({ cwd: testDir, ignore: [] })).filter(f => f.id.startsWith('SECURITY_PROTOTYPE_POLLUTION'));
        expect(failures.map(f => [f.line, f.certainty])).toEqual([[1, 'possible'], [2, 'possible'], [3, 'possible'], [4, 'likely']]);
        expect(failures.some(mustFix)).toBe(false);

        // A team that opted in with security.block keeps the block on a write; reads and the copy idiom stay possible.
        const strict = new ASTGate({ ast: { max_params: 10 }, security: { block: true } } as any);
        const opted = (await strict.run({ cwd: testDir, ignore: [] })).filter(f => f.id.startsWith('SECURITY_PROTOTYPE_POLLUTION'));
        expect(opted.map(f => [f.line, f.certainty, mustFix(f)])).toEqual([[1, 'possible', false], [2, 'possible', false], [3, 'possible', false], [4, 'proven', true]]);
    });

    it('does not attribute nested function complexity to parent function', async () => {
        const gate = new ASTGate({
            ast: { complexity: 3, max_params: 10 },
        } as any);

        fs.mkdirSync(path.join(testDir, 'src'), { recursive: true });
        fs.writeFileSync(
            path.join(testDir, 'src', 'nested.ts'),
            `
            function outer(flag: boolean) {
              function inner(x: number) {
                if (x > 0) { return 1; }
                if (x < 0) { return -1; }
                if (x === 0) { return 0; }
                return 0;
              }
              return flag ? inner(1) : inner(-1);
            }
            `,
            'utf-8'
        );

        const failures = await gate.run({ cwd: testDir, ignore: [] });
        const complexityTitles = failures
            .filter((failure) => failure.id === 'AST_COMPLEXITY')
            .map((failure) => failure.title);

        expect(complexityTitles.some((title) => title.includes("'outer'"))).toBe(false);
        // On the function's own line, with the function and the numbers in its details, not a generic sentence.
        const inner = failures.find((failure) => failure.id === 'AST_COMPLEXITY' && failure.title.includes("'inner'"));
        if (inner) {
            expect(inner.line).toBe(3);
            expect(inner.details).toMatch(/^Function 'inner' in \S+ has cyclomatic complexity \d+, over the limit of \d+$/);
        }
    });

    it('puts a complexity finding on the line its function starts, with what it measured', async () => {
        const gate = new ASTGate({ ast: { complexity: 2 } } as never);
        fs.writeFileSync(path.join(testDir, 'branchy.ts'), [
            'export const unrelated = 1;',
            '',
            'export function formatComment(kind: string, body: string): string {',
            "    if (kind === 'a') return body;",
            "    if (kind === 'b') return body.trim();",
            "    if (kind === 'c') return body.toUpperCase();",
            '    return body;',
            '}',
        ].join('\n'), 'utf-8');
        const found = (await gate.run({ cwd: testDir, ignore: [] })).find((failure) => failure.id === 'AST_COMPLEXITY' && failure.title.includes("'formatComment'"));
        expect(found?.line).toBe(3);
        expect(found?.lines).toEqual([3, 4, 5, 6, 7, 8]); // the whole function: a change to its body is a change to it
        expect(found?.details).toBe("Function 'formatComment' in branchy.ts has cyclomatic complexity 4, over the limit of 2");
    });

    it('counts a chain of the same && or || once, and each change of operator', async () => {
        const gate = new ASTGate({ ast: { complexity: 2 } } as never);
        fs.writeFileSync(path.join(testDir, 'guards.ts'), [
            'export function flat(a: boolean, b: boolean, c: boolean, d: boolean, e: boolean): boolean {',
            '    return a && b && (c && d) && e;',
            '}',
            'export function mixed(a: boolean, b: boolean, c: boolean, d: boolean): boolean {',
            '    return (a && b) || (c && d);',
            '}',
        ].join('\n'), 'utf-8');
        const titles = (await gate.run({ cwd: testDir, ignore: [] })).filter((failure) => failure.id === 'AST_COMPLEXITY').map((failure) => failure.title);
        // flat: 1 + one chain = 2, within the limit. mixed: 1 + || + two && chains = 4.
        expect(titles).toEqual(["Function 'mixed' has cyclomatic complexity of 4 (max: 2)"]);
    });

    it('counts a Python chain of and/or once', async () => {
        const gate = new ASTGate({ ast: { complexity: 2 } } as never);
        fs.writeFileSync(path.join(testDir, 'guards.py'), [
            'def flat(a, b, c, d, e):',
            '    return a and b and c and d and e',
            '',
            'def branchy(a, b):',
            '    if a and b:',
            '        return 1',
            '    return a or b',
        ].join('\n'), 'utf-8');
        const titles = (await gate.run({ cwd: testDir, ignore: [] })).filter((failure) => failure.id === 'AST_COMPLEXITY').map((failure) => failure.title);
        expect(titles).toEqual(["Function 'branchy' has complexity of 4 (max: 2)"]);
    });

    it('keeps a complexity finding the same, so a dismissal holds, when lines are added above its function', async () => {
        const gate = new ASTGate({ ast: { complexity: 2 } } as never);
        const body = ['export function formatComment(kind: string, body: string): string {', "    if (kind === 'a') return body;", "    if (kind === 'b') return body.trim();", "    if (kind === 'c') return body.toUpperCase();", '    return body;', '}'];
        const keyAfter = async (above: string[]) => {
            fs.writeFileSync(path.join(testDir, 'branchy.ts'), [...above, ...body].join('\n'), 'utf-8');
            const found = (await gate.run({ cwd: testDir, ignore: [] })).find((failure) => failure.id === 'AST_COMPLEXITY' && failure.title.includes("'formatComment'"));
            return { line: found?.line, key: found && findingKey(found) };
        };
        const before = await keyAfter([]);
        const after = await keyAfter(['export const added = 1;', 'export const another = 2;', '']);
        expect([before.line, after.line]).toEqual([1, 4]);
        expect(after.key).toBe(before.key);
    });
});
