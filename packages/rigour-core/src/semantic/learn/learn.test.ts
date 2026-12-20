import fs from 'fs';
import os from 'os';
import path from 'path';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'url';
import { forEachNode } from '../ast.js';
import { loadLearnCases, runLearnCase } from './benchmark.js';
import { guardsOf, namesIn, propertiesNamed } from './conditions.js';
import { functionKeyOf, isInvocation } from './identity.js';
import { learnFromFileChange, learnFromFix } from './learn.js';
import { loadLearnedRules, replaceLearnedRule, saveLearnedRule } from './store.js';
import type { LearnedRule } from './types.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../benchmarks/learn');

describe('learn benchmark', () => {
    for (const bench of loadLearnCases(ROOT)) {
        it(`${bench.name}: ${bench.note}`, async () => {
            const result = await runLearnCase(ROOT, bench);
            expect(result.problems).toEqual([]);
        });
    }
});

function parse(text: string): ts.SourceFile {
    return ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true);
}

function firstCall(sf: ts.SourceFile): ts.CallExpression | ts.NewExpression {
    let call: ts.CallExpression | ts.NewExpression | undefined;
    forEachNode(sf, (n) => { if (!call && isInvocation(n)) call = n; });
    return call!;
}

describe('guardsOf', () => {
    it('collects the spread condition and the value condition', () => {
        const sf = parse("h({ ...(ok ? { 'cache-control': fresh ? 'max-age=1' : 'no-store' } : {}) });");
        const [prop] = propertiesNamed(sf, 'cache-control');
        expect(namesIn(guardsOf(prop, firstCall(sf)))).toEqual(['fresh', 'ok']);
    });

    it('lists property names before receivers', () => {
        const sf = parse("h({ c: status === 200 && body.stepsAvailable !== false ? 'a' : 'b' });");
        const [prop] = propertiesNamed(sf, 'c');
        expect(namesIn(guardsOf(prop, firstCall(sf)))[0]).toBe('stepsAvailable');
    });
});

describe('functionKeyOf', () => {
    it('names nested arrows, methods and the module level', () => {
        const sf = parse('class A { run() { const inner = () => f(); } }\ng();\n');
        const keys: string[] = [];
        forEachNode(sf, (n) => { if (isInvocation(n)) keys.push(functionKeyOf(n)); });
        expect(keys).toEqual(['A.run>inner', '<module>']);
    });
});

describe('learned rule store', () => {
    let dir: string | undefined;
    afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = undefined; });

    it('round-trips a rule and skips files that are not rules', () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'learned-'));
        const rule: LearnedRule = {
            id: 'require-option-redirect-abcd1234', version: 1,
            pattern: { template: 'require-option', callee: { level: 'name', key: 'fetch' }, argIndex: 1, property: 'redirect' },
            message: 'm', severity: 'medium', source: { file: 'http.ts', function: 'post' },
            validation: { firesBefore: 1, firesAfter: 0, maxHits: 3, repoHits: [] },
        };
        saveLearnedRule(dir, rule);
        fs.writeFileSync(path.join(dir, '.rigour', 'rules', 'broken.json'), '{"id": 1}');
        expect(loadLearnedRules(dir)).toEqual([rule]);
    });
});

describe('saving a rule learned again', () => {
    let dir: string | undefined;
    afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = undefined; });

    it('replaces a saved rule with the same pattern, whatever its folder or blocking, and keeps others', () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'learned-dup-'));
        const pattern = { template: 'require-option' as const, callee: { level: 'name' as const, key: 'picomatch' }, argIndex: 1, property: 'dot' };
        const base: LearnedRule = {
            id: 'require-option-dot-aaaa1111', version: 1, pattern, message: 'm', severity: 'medium', within: 'packages/vite',
            source: { file: 'a.ts', function: 'f' }, validation: { firesBefore: 1, firesAfter: 0, maxHits: 3, repoHits: [] },
        };
        saveLearnedRule(dir, base);
        saveLearnedRule(dir, { ...base, id: 'require-option-nocase-bbbb2222', pattern: { ...pattern, property: 'nocase' } });
        // The same pattern written with its keys in another order is the same pattern.
        const reordered = { property: 'dot', argIndex: 1, callee: { key: 'picomatch', level: 'name' as const }, template: 'require-option' as const };
        const { replaced } = replaceLearnedRule(dir, { ...base, id: 'require-option-dot-cccc3333', pattern: reordered, within: undefined, blocking: true });
        expect(replaced).toEqual(['require-option-dot-aaaa1111']);
        expect(loadLearnedRules(dir).map(r => r.id).sort()).toEqual(['require-option-dot-cccc3333', 'require-option-nocase-bbbb2222']);
    });
});

describe('learning from a fix in one package', () => {
    let root: string | undefined;
    afterEach(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); root = undefined; });

    const GLOB = 'export interface Options { dot?: boolean }\nexport function match(p: string, o?: Options): boolean { return !!p && !!o; }\n';
    const OTHER = 'export function match(p: string, o?: { dot?: boolean }): boolean { return !!p && !!o; }\n';
    const use = (from: string, options: string) => `import { match } from '${from}';\nexport function fixed() {\n  return match('a', ${options});\n}\n`;

    /** Before and after trees plus the repository as it is now; `files` are written to all three, `fixed` differs. */
    function trees(files: Record<string, string>, fixed: string, before: string, after: string) {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-pkg-'));
        const put = (tree: string, rel: string, body: string) => {
            fs.mkdirSync(path.dirname(path.join(root!, tree, rel)), { recursive: true });
            fs.writeFileSync(path.join(root!, tree, rel), body);
        };
        for (const tree of ['before', 'after', 'repo']) for (const [rel, body] of Object.entries(files)) put(tree, rel, body);
        put('before', fixed, before);
        put('after', fixed, after);
        put('repo', fixed, after);
        return { beforeDir: path.join(root, 'before'), afterDir: path.join(root, 'after'), repoDir: path.join(root, 'repo'), files: [fixed] };
    }

    it('defaults to the top-level folder in a single-package repository, and to the whole repository for a file at the root', async () => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-within-'));
        fs.writeFileSync(path.join(root, 'package.json'), '{}');
        // A library that is not installed: the call resolves to nothing, so the rule matches it by name.
        const fix = (options: string) => `import { match } from 'not-installed-glob';\nexport function fixed() {\n  return match('a', ${options});\n}\n`;
        const [nested] = (await learnFromFileChange(root, 'src/server/index.ts', fix('{}'), fix('{ dot: true }'))).learned;
        expect(nested.pattern.callee.level).toBe('name');
        expect(nested.within).toBe('src');
        const [atRoot] = (await learnFromFileChange(root, 'index.ts', fix('{}'), fix('{ dot: true }'))).learned;
        expect(atRoot.within).toBeUndefined();
        // A function of this repository is the same API wherever it is called: the whole repository.
        const declared = (options: string) => `declare function match(p: string, o?: { dot?: boolean }): boolean;\nexport function fixed() {\n  return match('a', ${options});\n}\n`;
        const [byDeclaration] = (await learnFromFileChange(root, 'src/server/index.ts', declared('{}'), declared('{ dot: true }'))).learned;
        expect(byDeclaration.pattern.callee.level).toBe('declaration');
        expect(byDeclaration.within).toBeUndefined();
    }, 30_000);

    it('keys the rule on the declaration and applies it to the whole repository, or to the package when the repository has too many other hits', async () => {
        const files = {
            'packages/a/package.json': '{}',
            'packages/a/src/glob.ts': GLOB,
            'packages/a/src/other.ts': OTHER,
            // Same name, different function: not a hit for a rule about packages/a/src/glob.ts#match.
            'packages/a/src/same-name.ts': use('./other', '{}'),
            // Same API in another package: within the rule's reach, since the call resolves to the same declaration.
            'packages/b/src/elsewhere.ts': use('../../a/src/glob', '{}'),
        };
        const input = trees(files, 'packages/a/src/use.ts', use('./glob', '{}'), use('./glob', '{ dot: true }'));
        const report = await learnFromFix(input);
        expect(report.learned).toHaveLength(1);
        const [rule] = report.learned;
        expect(rule.pattern.callee).toEqual({ level: 'declaration', key: 'packages/a/src/glob.ts#match' });
        expect(rule.within).toBeUndefined();
        expect(rule.blocking).toBeUndefined();
        expect(rule.validation.repoHits).toEqual(['packages/b/src/elsewhere.ts:3']);

        const narrowed = await learnFromFix({ ...input, within: 'packages/a' });
        expect(narrowed.learned[0].within).toBe('packages/a');
        expect(narrowed.learned[0].validation.repoHits).toEqual([]);
        expect(narrowed.learned[0].id).not.toBe(rule.id);
    }, 30_000);

    it('falls back to the package when the rule fires too often across the repository at the fix', async () => {
        const crowded: Record<string, string> = { 'packages/a/package.json': '{}', 'packages/a/src/glob.ts': GLOB };
        for (let i = 0; i < 4; i++) crowded[`packages/b/src/call${i}.ts`] = use('../../a/src/glob', '{}');
        const [rule] = (await learnFromFix(trees(crowded, 'packages/a/src/use.ts', use('./glob', '{}'), use('./glob', '{ dot: true }')))).learned;
        expect(rule.pattern.callee.level).toBe('declaration');
        expect(rule.within).toBe('packages/a');
        expect(rule.validation.repoHits).toEqual([]);
    }, 30_000);

    it('counts other hits in the repository at the fix, and lists where the rule fires today apart', async () => {
        const input = trees({ 'src/glob.ts': GLOB }, 'src/use.ts', use('./glob', '{}'), use('./glob', '{ dot: true }'));
        // Today: four calls written since the fix, more than maxHits; they never reject or narrow the rule.
        const today = path.join(root!, 'today');
        fs.cpSync(input.afterDir, today, { recursive: true });
        for (let i = 0; i < 4; i++) fs.writeFileSync(path.join(today, 'src', `later${i}.ts`), use('./glob', '{}'));
        const report = await learnFromFix({ ...input, repoDir: input.afterDir, currentDir: today });
        const [rule] = report.learned;
        expect(rule.pattern.scope).toBeUndefined();
        expect(rule.validation.repoHits).toEqual([]);
        expect(report.openNow?.[rule.id]).toEqual(['src/later0.ts:3', 'src/later1.ts:3', 'src/later2.ts:3', 'src/later3.ts:3']);
    }, 30_000);

    it('learns from a fix to an option passed through, and reports only literal calls that miss it', async () => {
        const passThrough = (options: string) => `import { match, type Options } from './glob';\nexport function fixed(o: Options) {\n  return match('a', ${options});\n}\n`;
        const input = trees({
            'src/glob.ts': GLOB,
            'src/literal.ts': use('./glob', '{}'),
            'src/forwarded.ts': passThrough('o'),
        }, 'src/use.ts', passThrough('o'), passThrough('{ ...o, dot: true }'));
        const [rule] = (await learnFromFix(input)).learned;
        expect(rule.pattern.scope).toBeUndefined();
        expect(rule.validation.repoHits).toEqual(['src/literal.ts:3']);
    }, 30_000);
});
