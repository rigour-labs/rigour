import fs from 'fs';
import os from 'os';
import path from 'path';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { forEachNode } from '../ast.js';
import { analyzeFiles } from '../engine.js';
import { programBatches } from '../program.js';
import { compileLearnedRule, normalizeWithin } from './compile.js';
import { optionState } from './conditions.js';
import { invocationArgs, isInvocation, type Invocation } from './identity.js';
import type { LearnedPattern, LearnedRule } from './types.js';

let dir: string | undefined;
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = undefined; });

function write(files: Record<string, string>): string {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'learned-compile-'));
    for (const [name, body] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), body);
    }
    return dir;
}

/** The checker and every `probe(...)`-style call to `name` in main.ts. */
function calls(files: Record<string, string>, name: string): { checker: ts.TypeChecker; found: Invocation[] } {
    const root = write(files);
    const [program] = [...programBatches([path.join(root, 'main.ts')], { strict: true, noEmit: true })];
    const found: Invocation[] = [];
    forEachNode(program.getSourceFile(path.join(root, 'main.ts'))!, (n) => {
        if (isInvocation(n) && ts.isIdentifier(n.expression) && n.expression.text === name) found.push(n);
    });
    return { checker: program.getTypeChecker(), found };
}

function rule(pattern: LearnedPattern, extra: Partial<LearnedRule> = {}): LearnedRule {
    return {
        id: 'require-option-dot-12345678', version: 1, pattern,
        message: 'match() is missing `dot`; a fix in src/fixed.ts added it to the same call.', severity: 'medium',
        source: { file: 'src/fixed.ts', function: 'fixed' },
        validation: { firesBefore: 1, firesAfter: 0, maxHits: 3, repoHits: [] },
        ...extra,
    };
}

const dot = (callee: LearnedPattern['callee'], scope?: { file: string; fn: string }): LearnedPattern =>
    ({ template: 'require-option', callee, argIndex: 1, property: 'dot', ...(scope ? { scope } : {}) });

function run(root: string, files: string[], learned: LearnedRule, options = {}) {
    return analyzeFiles(root, files, { rules: [compileLearnedRule(learned, options)] });
}

const GLOB = 'export interface Options { dot?: boolean; nocase?: boolean }\nexport function match(p: string, o?: Options): boolean { return !!p && !!o; }\n';

describe('optionState', () => {
    const PRELUDE = 'interface Options { dot?: boolean; nocase?: boolean }\ndeclare function probe(p: string, o?: Options): void;\n';
    const states = (body: string) => {
        const { checker, found } = calls({ 'main.ts': PRELUDE + body }, 'probe');
        return found.map(call => optionState(checker, invocationArgs(call)[1], 'dot'));
    };

    it('reads an object literal: set, unset, or a missing argument (unset)', () => {
        expect(states("probe('a', { dot: true });\nprobe('a', { nocase: true });\nprobe('a');\n")).toEqual(['set', 'unset', 'unset']);
    });

    it('follows a variable to the literal it was built from', () => {
        expect(states("const withDot = { dot: true };\nconst without = { nocase: true };\nprobe('a', withDot);\nprobe('a', without);\n")).toEqual(['set', 'unset']);
    });

    it('cannot read an option passed through a parameter or a call result: unknown, never unset', () => {
        expect(states("declare function make(): Options;\nexport function f(o: Options) { probe('a', o); probe('a', make()); }\n")).toEqual(['unknown', 'unknown']);
    });

    it('treats an unresolved spread as unknown, and a key beside it as set', () => {
        expect(states("export function f(o: Options) { probe('a', { ...o, nocase: true }); probe('a', { ...o, dot: true }); }\n")).toEqual(['unknown', 'set']);
    });

    it('takes a declared type that requires the property as set', () => {
        expect(states("interface Strict { dot: boolean }\nexport function f(o: Strict) { probe('a', o); }\n")).toEqual(['set']);
    });
});

describe('a saved rule against today\'s code', () => {
    const use = "import { match } from './glob';\nexport const m = match('a', {});\n";
    const fires = (glob: string, key = 'src/glob.ts#match') => run(write({ 'src/glob.ts': glob, 'src/use.ts': use }), ['src/use.ts'], rule(dot({ level: 'declaration', key }))).length;

    it('stays silent when the option is gone from the parameter type (renamed or removed since the fix)', () => {
        expect(fires('export function match(p: string, o?: { nocase?: boolean }): boolean { return !!p && !!o; }\n')).toBe(0);
        expect(fires(GLOB)).toBe(1);
    });

    it('keeps its say where the type cannot rule the option out: an index signature or any', () => {
        expect(fires('export function match(p: string, o?: Record<string, unknown>): boolean { return !!p && !!o; }\n')).toBe(1);
        expect(fires('export function match(p: string, o?: any): boolean { return !!p && !!o; }\n')).toBe(1);
    });

    it('lets a rule learned on exec match execSync from the same module, and nothing else ending in Sync', () => {
        const root = write({
            'src/run.ts': 'export interface O { dot?: boolean }\nexport function exec(c: string, o?: O) { return c && o; }\nexport function execSync(c: string, o?: O) { return c && o; }\nexport function spawnSync(c: string, o?: O) { return c && o; }\n',
            'src/use.ts': "import { execSync, spawnSync } from './run';\nexport const r = execSync('ls', {});\nexport const s = spawnSync('ls', {});\n",
        });
        expect(run(root, ['src/use.ts'], rule(dot({ level: 'declaration', key: 'src/run.ts#exec' }))).map(f => f.line)).toEqual([2]);
    });
});

describe('matching a learned rule by declaration', () => {
    const files = {
        'src/glob.ts': GLOB,
        'src/other.ts': 'export function match(p: string, o?: { dot?: boolean }): boolean { return !!p && !!o; }\n',
        'src/use.ts': "import { match } from './glob';\nimport { match as otherMatch } from './other';\nexport const a = match('a', {});\nexport const b = otherMatch('a', {});\n",
        'src/untyped.ts': "declare const lib: any;\nexport const c = lib.match('a', {});\n",
    };

    it('fires on the declaration the fix was about, never on a different function with the same name', () => {
        const root = write(files);
        const found = run(root, ['src/use.ts', 'src/untyped.ts'], rule(dot({ level: 'declaration', key: 'src/glob.ts#match' })));
        expect(found.map(f => `${f.file}:${f.line}`)).toEqual(['src/use.ts:3']);
    });

    it('stays silent when the declaration no longer resolves, rather than matching by name', () => {
        const root = write(files);
        expect(run(root, ['src/use.ts', 'src/untyped.ts'], rule(dot({ level: 'declaration', key: 'src/gone.ts#match' })))).toEqual([]);
    });
});

describe('an option the engine cannot read', () => {
    const files = { 'src/glob.ts': GLOB, 'src/use.ts': "import { match, type Options } from './glob';\nexport function fixed(o: Options) { return match('a', o); }\n" };

    it('is silent in a review for a general rule', () => {
        const root = write(files);
        expect(run(root, ['src/use.ts'], rule(dot({ level: 'declaration', key: 'src/glob.ts#match' })))).toEqual([]);
    });

    it('fires for a regression guard on the fixed call, and when validating on the fix itself', () => {
        const root = write(files);
        expect(run(root, ['src/use.ts'], rule(dot({ level: 'declaration', key: 'src/glob.ts#match' }, { file: 'src/use.ts', fn: 'fixed' })))).toHaveLength(1);
        expect(run(root, ['src/use.ts'], rule(dot({ level: 'declaration', key: 'src/glob.ts#match' })), { unknownIsUnset: true })).toHaveLength(1);
    });
});

describe('where a learned rule applies', () => {
    it('normalizes the folder and treats none or . as the whole repository', () => {
        expect(normalizeWithin('./packages/vite/')).toBe('packages/vite');
        expect(normalizeWithin('.')).toBeUndefined();
        expect(normalizeWithin(undefined)).toBeUndefined();
        expect(normalizeWithin('.github')).toBe('.github');
    });

    it('runs only inside its folder, not in a sibling whose name starts the same; a rule saved without one runs everywhere', () => {
        const use = "import { match } from '../../shared/glob';\nexport const a = match('a', {});\n";
        const root = write({ 'shared/glob.ts': GLOB, 'packages/a/use.ts': use, 'packages/ab/use.ts': use, 'packages/b/use.ts': use });
        const pattern = dot({ level: 'declaration', key: 'shared/glob.ts#match' });
        const files = ['packages/a/use.ts', 'packages/ab/use.ts', 'packages/b/use.ts'];
        expect(run(root, files, rule(pattern, { within: 'packages/a' })).map(f => f.file)).toEqual(['packages/a/use.ts']);
        expect(run(root, files, rule(pattern, { within: './packages/a/' })).map(f => f.file)).toEqual(['packages/a/use.ts']);
        expect(run(root, files, rule(pattern)).map(f => f.file).sort()).toEqual(files);
    });
});

describe('a learned finding', () => {
    const pattern = dot({ level: 'declaration', key: 'src/glob.ts#match' });

    it('advises unless the rule was saved as blocking', () => {
        const root = write({ 'src/glob.ts': GLOB, 'src/use.ts': "import { match } from './glob';\nexport const a = match('a', {});\n" });
        expect(run(root, ['src/use.ts'], rule(pattern))[0].certainty).toBe('likely');
        expect(run(root, ['src/use.ts'], rule(pattern, { blocking: true }))[0].certainty).toBe('proven');
    });

    it('keeps the same key when the code above it moves', () => {
        const body = "import { match } from './glob';\nexport function load() {\n  return match('a', { nocase: true });\n}\n";
        const root = write({ 'src/glob.ts': GLOB, 'src/use.ts': body });
        const [first] = run(root, ['src/use.ts'], rule(pattern));
        fs.writeFileSync(path.join(root, 'src/use.ts'), `// a comment\n\n${body.replace('return match', 'return  match')}`);
        const [moved] = run(root, ['src/use.ts'], rule(pattern));
        expect(moved.line).toBe(first.line + 2);
        expect(moved.key).toBe(first.key);
        expect(first.key).not.toMatch(/:\d/);
    });
});
