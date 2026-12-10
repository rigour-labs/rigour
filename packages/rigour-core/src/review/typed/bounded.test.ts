/**
 * The typed checks within a memory and a time limit (bounded.ts). A large monorepo's TypeScript program ran 4 GB and
 * 10 GB reviews out of memory; with the typed checks off the same review finished in 30 s. From source, these tests
 * run the source worker through tsx, never a built one that may be older than the source.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigSchema } from '../../types/index.js';
import { reviewChange } from '../review.js';
import { boundedTypedChecks } from './bounded.js';
import { workerEnv } from './worker-env.js';
import { loadProgram } from './program.js';

let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const config = ConfigSchema.parse({ version: 1, gates: { unused_exports: { enabled: false }, orphan_files: { enabled: false } } });
const typescriptDir = path.dirname(createRequire(import.meta.url).resolve('typescript/package.json'));
const QUERY = "import { from, type Row } from './db';\nexport async function scan(since: string): Promise<Row[]> {\n    return from('t').not('set_id', 'is', null).gte('set_id', since).returns<Row[]>();\n}\n";

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'typed-bounded-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    write('package.json', '{"name":"fixture","devDependencies":{"typescript":"*"}}\n');
    write('tsconfig.json', '{"compilerOptions":{"strict":true,"module":"esnext","target":"es2022","moduleResolution":"bundler","skipLibCheck":true},"include":["src"]}\n');
    write('.gitignore', 'node_modules\n');
    fs.mkdirSync(path.join(repo, 'node_modules'));
    fs.symlinkSync(typescriptDir, path.join(repo, 'node_modules/typescript'), 'junction');
    write('src/db.ts', "export interface Row { id: string; set_id: string | null }\nexport class Query<T> {\n    not(_c: string, _o: string, _v: unknown): Query<T> { return this; }\n    gte(_c: string, _v: unknown): Query<T> { return this; }\n    returns<R>(): Promise<R> { return Promise.resolve([] as unknown as R); }\n}\nexport function from(_t: string): Query<unknown> { return new Query(); }\n");
    // A made-up large project: 400 modules the change never imports, all in the tsconfig's file list.
    for (let i = 0; i < 400; i++) write(`src/area${i % 20}/module${i}.ts`, `export interface Shape${i} { id: string; value${i}: number }\nexport const make${i} = (id: string): Shape${i} => ({ id, value${i}: ${i} });\n`);
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feature');
    write('src/scan.ts', QUERY);
    git('add', '-A');
    git('commit', '-qm', 'scan');
});
afterEach(() => { fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

const changed = { 'src/scan.ts': new Set([1, 2, 3, 4]) };

describe('the typed checks on a large project', () => {
    it('build their program from the changed files and what they import, not every file the tsconfig includes', () => {
        const whole = loadProgram(repo, { projectCode: false });
        const scoped = loadProgram(repo, { projectCode: false, roots: ['src/scan.ts'] });
        if (!('program' in whole) || !('program' in scoped)) throw new Error('no program');
        expect(whole.program.inProgram.size).toBe(402);
        expect([...scoped.program.inProgram].sort()).toEqual(['src/db.ts', 'src/scan.ts']); // the rest is read as text
        expect(loadProgram(repo, { projectCode: false, roots: ['README.md'] })).toEqual({ skip: 'no changed file is in the tsconfig' });
    });

    it('run in a process of their own and find what they find in this one', () => {
        const result = boundedTypedChecks(repo, changed, config, { projectCode: false });
        expect(result.failures.map(f => [f.id, f.files?.[0], f.line])).toEqual(expect.arrayContaining([['duplicate-null-filter', 'src/scan.ts', 3], ['nullable-filtered-column', 'src/scan.ts', 3]]));
        expect(result.notJudged).toBeUndefined();
    }, 120_000);

    it('give the worker only what node needs from the environment, never a secret', () => {
        const env = workerEnv({ PATH: '/bin', HOME: '/h', NODE_OPTIONS: '--x', TMPDIR: '/t', TEMP: 'C:\\t', SystemRoot: 'C:\\W', GITHUB_TOKEN: 'x', ACME_API_KEY: 'y', AWS_SECRET_ACCESS_KEY: 'z' });
        expect(Object.keys(env).sort()).toEqual(['HOME', 'NODE_OPTIONS', 'PATH', 'SystemRoot', 'TEMP', 'TMPDIR']);
    });

    it('are a gate error past their limits in an independent or CI review, which enforces, and not judged on a person\'s machine', () => {
        const memory = { limits: { heapMb: 16, timeoutMs: 60_000 } };
        expect(boundedTypedChecks(repo, changed, config, { projectCode: false }, { ...memory, untrusted: true })).toEqual({ failures: [], hints: [], notRun: "the typed checks needed more than their 16 MB memory limit to build this project's TypeScript program: not judged" });
        const time = boundedTypedChecks(repo, changed, config, { projectCode: false }, { limits: { heapMb: 512, timeoutMs: 50 }, untrusted: true });
        expect(time.notRun).toBe('the typed checks took longer than their 50 ms limit on this project: not judged');
        expect(time.notJudged).toBeUndefined();
    }, 120_000);

    it('are not judged, never a crash, past their memory or their time limit', async () => {
        const memory = boundedTypedChecks(repo, changed, config, { projectCode: false }, { limits: { heapMb: 16, timeoutMs: 60_000 } });
        expect(memory).toEqual({ failures: [], hints: [], notJudged: "the typed checks needed more than their 16 MB memory limit to build this project's TypeScript program: not judged" });
        const time = boundedTypedChecks(repo, changed, config, { projectCode: false }, { limits: { heapMb: 512, timeoutMs: 50 } });
        expect(time.notJudged).toBe('the typed checks took longer than their 50 ms limit on this project: not judged');
        // A whole review, with the typed checks in their own process at the default limits: it completes and judges them.
        const review = await reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, typed: true });
        expect(review.status).not.toBe('ERROR');
        expect(review.typedNotJudged).toBeUndefined();
        expect(review.findings.map(f => f.id)).toContain('duplicate-null-filter');
    }, 120_000);
});
