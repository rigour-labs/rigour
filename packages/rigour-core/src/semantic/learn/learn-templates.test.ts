import fs from 'fs';
import os from 'os';
import path from 'path';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { forEachNode } from '../ast.js';
import { analyzeFiles } from '../engine.js';
import { compileLearnedRule } from './compile.js';
import { calleeImportOf, isInvocation, type Invocation } from './identity.js';
import { learnFromFileChange } from './learn.js';

let dir: string | undefined;
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = undefined; });

function repo(files: Record<string, string>): string {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-templates-'));
    for (const [name, body] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), body);
    }
    return dir;
}

function callsIn(cwd: string, file: string, text: string): Invocation[] {
    const sf = ts.createSourceFile(path.join(cwd, file), text, ts.ScriptTarget.Latest, true);
    const found: Invocation[] = [];
    forEachNode(sf, n => { if (isInvocation(n)) found.push(n); });
    return found;
}

describe('a callee identified by its import', () => {
    it('names the module and export for named, default, namespace and require bindings', () => {
        const cwd = '/repo';
        const text = [
            "import { exec as run } from 'node:child_process';",
            "import cp from 'child_process';",
            "import * as fsp from 'fs/promises';",
            "import helpers, { normalizePath } from '../utils/index.ts';",
            "const { spawnSync } = require('child_process');",
            'run(a); cp.execSync(a); fsp.readFile(a); normalizePath(a); helpers.clean(a); spawnSync(a); local(a); re.exec(a);',
            'function invoke(run) { run(a); }',
            'function inner() { const cp = other(); cp.execSync(a); }',
        ].join('\n');
        const keys = callsIn(cwd, 'src/node/server.ts', text).map(call => calleeImportOf(cwd, call));
        expect(keys).toEqual([
            undefined, // require('child_process') itself
            'child_process#exec', 'child_process#execSync', 'fs/promises#readFile', 'src/utils#normalizePath',
            'src/utils#default.clean', 'child_process#spawnSync', undefined, undefined,
            undefined, // a parameter that hides the import
            undefined, undefined, // other(), and a local that hides the import
        ]);
    });

    it('lets an option rule on one child_process spawner reach the others and a Sync twin, whichever argument holds the options', () => {
        const root = repo({
            'src/use.ts': [
                "import { execSync, spawn, fork } from 'node:child_process';",
                "import { readFileSync, writeFile } from './fs';",
                "export const a = execSync('ls', { cwd });",
                "export const b = spawn('git', ['status'], { cwd });",
                "export const c = spawn('git', ['status'], { cwd, windowsHide: true });",
                "export const d = fork('worker.js');",
                "export const e = readFileSync(p, {});",
                "export const f = writeFile(p, {});",
                "export const g = spawn('git', ['status'], options());",
                "export const h = spawn('git', ['status'], ready ? a : b);",
                '',
            ].join('\n'),
        });
        const option = (key: string) => compileLearnedRule({
            id: 'require-option-windowshide-12345678', version: 1,
            pattern: { template: 'require-option', callee: { level: 'import', key }, argIndex: 1, property: 'windowsHide' },
            message: 'm', severity: 'medium', source: { file: 'src/x.ts', function: 'x' },
            validation: { firesBefore: 1, firesAfter: 0, maxHits: 3, repoHits: [] },
        });
        expect(analyzeFiles(root, ['src/use.ts'], { rules: [option('child_process#exec')] }).map(f => f.line)).toEqual([3, 4, 6]);
        expect(analyzeFiles(root, ['src/use.ts'], { rules: [option('src/fs#readFile')] }).map(f => f.line)).toEqual([7]);
    });
});

describe('learning from a fix in code whose types do not resolve', () => {
    // Vite fixed `exec` in June 2025 and the same bug in `execSync` in November: one fix should point at the other.
    const fix = (options: string) => `import { exec } from 'node:child_process';\nexport function realPath() {\n  exec('net use', ${options}(error, stdout) => stdout);\n}\n`;
    const elsewhere = "import { execSync, spawn } from 'node:child_process';\nexport function cache(cwd: string) {\n  execSync('yarn config get cacheFolder', { cwd });\n  spawn('git', ['status'], { cwd, windowsHide: true });\n}\n";

    it('learns the option by import and points at the sibling spawners that miss it', async () => {
        const root = repo({ 'src/utils.ts': fix('{ windowsHide: true }, '), 'src/server.ts': elsewhere });
        const report = await learnFromFileChange(root, 'src/utils.ts', fix(''), fix('{ windowsHide: true }, '));
        expect(report.learned).toHaveLength(1);
        const [rule] = report.learned;
        expect(rule.pattern).toMatchObject({ template: 'require-option', property: 'windowsHide', callee: { level: 'import', key: 'child_process#exec' } });
        expect(rule.within).toBeUndefined();
        expect(rule.validation.repoHits).toEqual(['src/server.ts:3']);
    }, 30_000);
});

describe('learning a callee swap', () => {
    const fix = (callee: string) => `import path from 'node:path';\nexport function toUrl(root: string, file: string) {\n  return ${callee}(root, file);\n}\n`;

    it('learns "use the new callee" and points at calls that still use the old one with other arguments', async () => {
        const root = repo({
            'src/url.ts': fix('path.posix.join'),
            'src/other.ts': "import path from 'node:path';\nexport const a = path.join(base, name);\nexport const b = path.posix.join(base, name);\n",
        });
        const report = await learnFromFileChange(root, 'src/url.ts', fix('path.join'), fix('path.posix.join'));
        expect(report.learned.map(r => r.pattern)).toEqual([
            { template: 'prefer-callee', callee: { level: 'import', key: 'path#join' }, replacement: 'path.posix.join' },
        ]);
        expect(report.learned[0].message).toContain('path.posix.join()');
        expect(report.learned[0].validation.repoHits).toEqual(['src/other.ts:2']);
    }, 30_000);

    it('learns nothing from a switch to the Sync twin: that is about where the call runs', async () => {
        const sync = (callee: string) => `import fs from 'node:fs';\nexport function clean(dir: string) {\n  return ${callee}(dir, { recursive: true });\n}\n`;
        const root = repo({ 'src/clean.ts': sync('fs.rmSync'), 'src/other.ts': "import fs from 'node:fs';\nexport const a = fs.rm(d, { recursive: true });\n" });
        const report = await learnFromFileChange(root, 'src/clean.ts', sync('fs.rm'), sync('fs.rmSync'));
        expect(report.learned.filter(r => r.pattern.template === 'prefer-callee')).toEqual([]);
    }, 30_000);

    it('learns nothing when the arguments changed too: that is not the same call under another name', async () => {
        const root = repo({ 'src/url.ts': fix('path.posix.join') });
        const before = fix('path.join').replace('(root, file)', '(root)');
        const report = await learnFromFileChange(root, 'src/url.ts', before, fix('path.posix.join'));
        expect(report.learned.filter(r => r.pattern.template === 'prefer-callee')).toEqual([]);
    }, 30_000);
});

describe('learning a wrapped argument', () => {
    const fix = (arg: string) => `import fs from 'node:fs';\nimport { normalizePath } from './paths';\nexport function load(id: string) {\n  return fs.readFileSync(${arg}, 'utf8');\n}\n`;

    it('learns the wrapper and points at calls that pass the argument bare, but not literals or wrapped ones', async () => {
        const root = repo({
            'src/load.ts': fix('normalizePath(id)'),
            'src/paths.ts': 'export function normalizePath(p: string) { return p; }\n',
            'src/other.ts': [
                "import fs from 'node:fs';",
                "import { normalizePath } from './paths';",
                "export const a = (file: string) => fs.readFileSync(file, 'utf8');",
                "export const b = (file: string) => fs.readFileSync(normalizePath(file), 'utf8');",
                "export const c = () => fs.readFileSync('package.json', 'utf8');",
                '',
            ].join('\n'),
        });
        const report = await learnFromFileChange(root, 'src/load.ts', fix('id'), fix('normalizePath(id)'));
        const wrapper = report.learned.find(r => r.pattern.template === 'require-wrapper');
        expect(wrapper?.pattern).toMatchObject({ argIndex: 0, wrapper: 'normalizePath' });
        expect(wrapper?.validation.repoHits).toEqual(['src/other.ts:3']);
    }, 30_000);

    it('does not take a wrapped literal as a rule', async () => {
        const root = repo({ 'src/load.ts': fix("normalizePath('a')") });
        const report = await learnFromFileChange(root, 'src/load.ts', fix("'a'"), fix("normalizePath('a')"));
        expect(report.learned.filter(r => r.pattern.template === 'require-wrapper')).toEqual([]);
    }, 30_000);
});

describe('a callee-swap rule against other code', () => {
    it('fires only on the callee it learned, never on a Sync twin or inside the replacement itself', () => {
        const root = repo({ 'src/use.ts': "import fs from 'node:fs';\nexport const a = fs.readFile(p, cb);\nexport const b = fs.readFileSync(p);\nexport function readFile(p: string) { return fs.readFile(p, cb); }\n" });
        const learned = compileLearnedRule({
            id: 'prefer-callee-x-12345678', version: 1,
            pattern: { template: 'prefer-callee', callee: { level: 'import', key: 'fs#readFile' }, replacement: 'fsp.readFile' },
            message: 'm', severity: 'medium', source: { file: 'src/x.ts', function: 'x' },
            validation: { firesBefore: 1, firesAfter: 0, maxHits: 3, repoHits: [] },
        });
        expect(analyzeFiles(root, ['src/use.ts'], { rules: [learned] }).map(f => f.line)).toEqual([2]);
    });
});
