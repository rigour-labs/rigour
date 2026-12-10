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
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feature');
    write('src/scan.ts', QUERY);
    git('add', '-A');
    git('commit', '-qm', 'scan');
});
afterEach(() => { fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

const changed = { 'src/scan.ts': new Set([1, 2, 3, 4]) };
/** A source file whose syntax tree alone takes hundreds of MB: a worker with a small heap runs out of memory at once. */
const huge = () => write('src/huge.ts', `export const huge = [\n${Array.from({ length: 2_000_000 }, (_, i) => i).join(',\n')}\n];\n`);
const OUT_OF_MEMORY = "the typed checks needed more than their 96 MB memory limit to build this project's TypeScript program";

describe('the typed checks within their limits', () => {
    it('run in a process of their own and find what they find in this one', () => {
        const result = boundedTypedChecks(repo, changed, config, { projectCode: false });
        expect(result.failures.map(f => [f.id, f.files?.[0], f.line])).toEqual(expect.arrayContaining([['duplicate-null-filter', 'src/scan.ts', 3], ['nullable-filtered-column', 'src/scan.ts', 3]]));
        expect(result.notJudged).toBeUndefined();
    }, 120_000);

    it('give the worker only what node needs from the environment: never a token, NODE_AUTH_TOKEN included', () => {
        const env = workerEnv({ PATH: '/bin', HOME: '/h', NODE_OPTIONS: '--x', NODE_PATH: '/n', NODE_ENV: 'test', NODE_AUTH_TOKEN: 'npm', NODE_EXTRA_CA_CERTS: '/ca', TMPDIR: '/t', TEMP: 'C:\\t', SystemRoot: 'C:\\W', GITHUB_TOKEN: 'x', ACME_API_KEY: 'y', AWS_SECRET_ACCESS_KEY: 'z' });
        expect(Object.keys(env).sort()).toEqual(['HOME', 'NODE_ENV', 'NODE_OPTIONS', 'NODE_PATH', 'PATH', 'SystemRoot', 'TEMP', 'TMPDIR']);
    });

    it('are not judged past their memory limit on a person\'s machine', () => {
        huge();
        expect(boundedTypedChecks(repo, changed, config, { projectCode: false }, { limits: { heapMb: 96, timeoutMs: 120_000 } })).toEqual({ failures: [], hints: [], notJudged: `${OUT_OF_MEMORY}: not judged` });
    }, 180_000);

    it('could not run past their memory limit in an independent or CI review, which enforces', () => {
        huge();
        expect(boundedTypedChecks(repo, changed, config, { projectCode: false }, { limits: { heapMb: 96, timeoutMs: 120_000 }, untrusted: true })).toEqual({ failures: [], hints: [], notRun: `${OUT_OF_MEMORY}, so they could not run` });
    }, 180_000);

    it('are not judged past their time limit on a person\'s machine, and could not run in an enforcing review', () => {
        const local = boundedTypedChecks(repo, changed, config, { projectCode: false }, { limits: { heapMb: 512, timeoutMs: 50 } });
        expect(local).toEqual({ failures: [], hints: [], notJudged: 'the typed checks took longer than their 50 ms limit on this project: not judged' });
        const enforcing = boundedTypedChecks(repo, changed, config, { projectCode: false }, { limits: { heapMb: 512, timeoutMs: 50 }, untrusted: true });
        expect(enforcing).toEqual({ failures: [], hints: [], notRun: 'the typed checks took longer than their 50 ms limit on this project, so they could not run' });
    }, 120_000);

    it('complete a whole review at their default limits, and judge it', async () => {
        const review = await reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, typed: true });
        expect(review.status).not.toBe('ERROR');
        expect(review.typedNotJudged).toBeUndefined();
        expect(review.findings.map(f => f.id)).toContain('duplicate-null-filter');
    }, 120_000);
});
