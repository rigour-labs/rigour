import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigSchema } from '../../types/index.js';
import { reviewChange } from '../review.js';
import { boundedTypedChecks } from './bounded.js';
import { loadProgram } from './program.js';

/**
 * The typed checks on a large repository ran out of memory and ended the review, whatever the change: the program was
 * the tsconfig's whole file list, built in the review's own process. Now the program is the change's, and it is built
 * in a child process under a memory and time limit; past either, the checks are not judged and the review goes on.
 */
let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const config = ConfigSchema.parse({ version: 1, gates: { unused_exports: { enabled: false }, orphan_files: { enabled: false } } });
const lines = (file: string, ...at: number[]) => ({ [file]: new Set(at) });

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'typed-bounded-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    // No dependencies declared: the checks run without an install.
    write('package.json', '{"name":"fixture"}\n');
    write('tsconfig.json', '{"compilerOptions":{"strict":true,"noUncheckedIndexedAccess":true,"module":"esnext","target":"es2022","moduleResolution":"bundler"},"include":["src"]}\n');
    write('src/order.ts', 'export interface Order { id: string; note?: string }\nexport function total(order: Order): number { return order.id.length; }\n');
    write('src/checkout.ts', "import { total, type Order } from './order';\nexport const charge = (order: Order) => total(order);\n");
    write('src/unrelated.ts', 'export const banner = "hello";\n');
    write('src/unrelated-view.ts', "import { banner } from './unrelated';\nexport const view = banner.toUpperCase();\n");
    write('src/order.test.ts', "import { total } from './order';\nexport const t = total({ id: 'x' });\n");
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feature');
});
afterEach(() => { fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

describe('the typed checks\' program', () => {
    it('is rooted at the changed files and the files that name what they declare, with the tsconfig\'s options', () => {
        const loaded = loadProgram(repo, { projectCode: false }, ['src/order.ts']);
        if (!('program' in loaded)) throw new Error(JSON.stringify(loaded));
        const { program, inProgram } = loaded.program;
        const roots = program.getRootFileNames().map(file => path.relative(repo, file).split(path.sep).join('/')).sort();
        expect(roots).toEqual(['src/checkout.ts', 'src/order.ts']);
        expect([...inProgram].sort()).toEqual(['src/checkout.ts', 'src/order.ts']);
        expect(program.getCompilerOptions()).toMatchObject({ strict: true, noUncheckedIndexedAccess: true });
    });

    it('reads as text only the files outside the program that name what the change declares', () => {
        write('src/panel.svelte', '<script lang="ts">import type { Order } from "./order"; export let order: Order;</script>\n');
        write('src/other.svelte', '<p>nothing about it</p>\n');
        git('add', '-A');
        const loaded = loadProgram(repo, { projectCode: false }, ['src/order.ts']);
        if (!('program' in loaded)) throw new Error(JSON.stringify(loaded));
        expect(loaded.program.textFiles.map(f => f.file)).toEqual(['src/panel.svelte']);
    });
});

describe('the typed checks under a limit', () => {
    it('returns the checks\' own result within the limit', async () => {
        const result = await boundedTypedChecks(repo, lines('src/order.ts', 1), config, { projectCode: false });
        expect(result.notJudged).toBeUndefined();
        expect(result.error).toBeUndefined();
        expect(result.failures).toEqual([]);
    });

    it('starts nothing when there is nothing to check', async () => {
        expect(await boundedTypedChecks(repo, lines('README.md', 1), config, { projectCode: false }, { memoryMb: 1, timeoutMs: 1 })).toEqual({ failures: [], hints: [] });
    });

    it('is not judged, and says why, when the program needs more memory than its limit', async () => {
        const result = await boundedTypedChecks(repo, lines('src/order.ts', 1), config, { projectCode: false }, { memoryMb: 32, timeoutMs: 60_000 });
        expect(result.failures).toEqual([]);
        expect(result.error).toBeUndefined();
        expect(result.notJudged).toMatch(/needed more than 32 MB, their limit, and were stopped: not judged/);
    }, 60_000);

    it('is not judged, and says why, when the checks run past their time limit', async () => {
        const result = await boundedTypedChecks(repo, lines('src/order.ts', 1), config, { projectCode: false }, { memoryMb: 3072, timeoutMs: 50 });
        expect(result.notJudged).toMatch(/took longer than 0 s, their limit, and were stopped: not judged/);
    });

    it('leaves the review standing: the typed checks read SKIP, never a pass or a crash', async () => {
        write('src/order.ts', 'export interface Order { id: string; note?: string; rush?: boolean }\nexport function total(order: Order): number { return order.id.length; }\n');
        git('commit', '-qam', 'rush');
        const result = await reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, typed: true, typedLimits: { memoryMb: 32, timeoutMs: 60_000 } });
        expect(result.status).not.toBe('ERROR');
        expect(result.gateErrors).toEqual([]);
        expect(result.report?.summary.redundancy).toBe('SKIP');
        expect(result.typedNotJudged).toMatch(/32 MB/);
    }, 60_000);
});
