import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ASTGate } from './ast.js';
import { mustFix } from '../review/quiet.js';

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
            .map((failure) => failure.details);

        expect(complexityTitles.some((title) => title.includes("'outer'"))).toBe(false);
    });

    it('names the function in the message and points at its lines, so the review places it on the change', async () => {
        const gate = new ASTGate({ ast: { complexity: 3, max_params: 10 } } as any);
        fs.mkdirSync(path.join(testDir, 'src'), { recursive: true });
        fs.writeFileSync(path.join(testDir, 'src', 'grade.ts'), [
            'export const scale = 1;',
            'export function grade(x: number): number {',
            '  if (x > 3) { return 3; }',
            '  if (x > 2) { return 2; }',
            '  if (x > 1) { return 1; }',
            '  return 0;',
            '}',
            '',
        ].join('\n'), 'utf-8');
        const [found] = (await gate.run({ cwd: testDir, ignore: [] })).filter(f => f.id === 'AST_COMPLEXITY');
        expect(found).toMatchObject({
            title: 'High cyclomatic complexity',
            details: "Function 'grade' has cyclomatic complexity of 4 (max: 3)",
            files: ['src/grade.ts'],
            line: 2,
            lines: [2, 3, 4, 5, 6, 7],
        });
    });
});
