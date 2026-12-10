/**
 * The typed checks on a review build their program from the changed files and the files that import them. A reader, a
 * host or a caller in a file the program does not see is unknown: it can keep a finding from being reported, never
 * make one. And a caller in an unchanged file that imports the changed one is in the program, so its finding stays.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigSchema } from '../../types/index.js';
import { reviewChange } from '../review.js';

let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const config = ConfigSchema.parse({ version: 1, gates: { redundancy: {}, unused_exports: { enabled: false }, orphan_files: { enabled: false } } });
const typescriptDir = path.dirname(createRequire(import.meta.url).resolve('typescript/package.json'));

const DB = `export class Query<T> {
    not(_column: string, _operator: string, _value: unknown): Query<T> { return this; }
    returns<R>(): Promise<R> { return Promise.resolve([] as unknown as R); }
}
export function from(_table: string): Query<unknown> { return new Query(); }
`;

/** Files committed on main, so the change leaves them as they are. */
const unchanged = (files: Record<string, string>) => {
    git('checkout', '-q', 'main');
    for (const [file, body] of Object.entries(files)) write(file, body);
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-q', 'feature');
    git('reset', '-q', '--hard', 'main');
};
/** Files the change writes. */
const change = (files: Record<string, string>) => {
    for (const [file, body] of Object.entries(files)) write(file, body);
    git('add', '-A');
    git('commit', '-qm', 'change');
};
const review = () => reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, typed: true });
const named = (findings: Array<{ id: string; files?: string[]; line?: number }>, id: string) => findings.filter(f => f.id === id).map(f => [f.files?.[0], f.line]);

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'typed-unseen-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    write('package.json', '{"name":"fixture","devDependencies":{"typescript":"*"}}\n');
    write('tsconfig.json', '{"compilerOptions":{"strict":true,"module":"esnext","target":"es2022","moduleResolution":"bundler","skipLibCheck":true},"include":["src"]}\n');
    write('.gitignore', 'node_modules\n');
    fs.mkdirSync(path.join(repo, 'node_modules'));
    fs.symlinkSync(typescriptDir, path.join(repo, 'node_modules/typescript'), 'junction');
    write('src/db.ts', DB);
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feature');
});
afterEach(() => { fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

describe('write-only-property with its readers in unchanged files', () => {
    const BASE = {
        'src/cfg.ts': 'export interface Cfg { name: string }\n',
        // A helper that hands the value to a callback: use.ts reads it there without naming the type or its module.
        'src/load.ts': "import type { Cfg } from './cfg';\nexport function apply(c: Cfg, f: (c: Cfg) => number): number { return f(c); }\n",
    };

    it('is not reported when an unchanged file outside the program reads the property', async () => {
        unchanged({ ...BASE, 'src/use.ts': "import { apply } from './load';\nexport const limitOf = (x: Parameters<typeof apply>[0]) => apply(x, c => c.limit + c.name.length);\n" });
        change({
            'src/cfg.ts': 'export interface Cfg { name: string; limit: number }\n',
            'src/make.ts': "import type { Cfg } from './cfg';\nexport const made: Cfg = { name: 'a', limit: 3 };\n",
        });
        const result = await review();
        expect(named(result.findings, 'write-only-property')).toEqual([]);
        expect(result.findings.map(f => f.id)).not.toContain('typed-checks-unavailable');
    }, 60_000);

    it('is still reported when no file, seen or not, reads it', async () => {
        unchanged({ ...BASE, 'src/use.ts': "import { apply } from './load';\nexport const nameOf = (x: Parameters<typeof apply>[0]) => apply(x, c => c.name.length);\n" });
        change({
            'src/cfg.ts': 'export interface Cfg { name: string; limit: number }\n',
            'src/make.ts': "import type { Cfg } from './cfg';\nexport const made: Cfg = { name: 'a', limit: 3 };\n",
        });
        expect(named((await review()).findings, 'write-only-property')).toEqual([['src/cfg.ts', 1]]);
    }, 60_000);
});

describe('dead-null-guard with a query in an unchanged file', () => {
    const SESSIONS = `import { from } from './db';
import type { Session } from './rows';
export async function endedSessions(): Promise<Session[]> {
    return from('sessions').not('ended_at', 'is', null).returns<Session[]>();
}
`;
    const SUMMARY = `import { endedSessions } from './sessions';
export async function summary(): Promise<string[]> {
    const rows = await endedSessions();
    return rows.map(row => row.ended_at ?? 'open');
}
`;
    const ROWS = 'export interface Session { id: string; ended_at: string | null }\n';

    it('is not reported when an unchanged file outside the program returns the rows unfiltered', async () => {
        unchanged({ 'src/rows.ts': ROWS, 'src/all.ts': "import { from } from './db';\nimport type { Session } from './rows';\nexport const all = () => from('sessions').returns<Session[]>();\n" });
        change({ 'src/sessions.ts': SESSIONS, 'src/summary.ts': SUMMARY });
        expect(named((await review()).advisory, 'dead-null-guard')).toEqual([]);
    }, 60_000);

    it('is still reported when the filtered query is in an unchanged file the change imports', async () => {
        unchanged({ 'src/rows.ts': ROWS, 'src/sessions.ts': SESSIONS, 'src/count.ts': "import { endedSessions } from './sessions';\nexport const count = async () => (await endedSessions()).length;\n" });
        change({ 'src/summary.ts': SUMMARY });
        expect(named((await review()).advisory, 'dead-null-guard')).toEqual([['src/summary.ts', 4]]);
    }, 60_000);
});

describe('constant-argument with its callers in unchanged files', () => {
    const RENDER = "export function render(flag: boolean): string { return flag ? 'compact' : 'full'; }\n";

    it('is reported when the change renames the parameter and every caller is unchanged', async () => {
        // Only the function changed: its callers import it, so they are in the program.
        unchanged({
            'src/render.ts': RENDER,
            'src/p1.ts': "import { render } from './render';\nexport const one = render(true);\n",
            'src/p2.ts': "import { render } from './render';\nexport const two = render(true);\n",
        });
        change({ 'src/render.ts': "export function render(compact: boolean): string { return compact ? 'compact' : 'full'; }\n" });
        expect(named((await review()).advisory, 'constant-argument')).toEqual([['src/render.ts', 1]]);
    }, 60_000);

    it('is not reported when an unchanged file outside the program calls it with another value', async () => {
        unchanged({
            'src/render.ts': RENDER,
            'src/index.ts': "export { render } from './render';\n",
            'src/p3.ts': "import { render } from './index';\nexport const three = render(false);\n",
        });
        change({
            // The change edits the function (the check looks only at functions a change declares) and adds two callers.
            'src/render.ts': "export function render(flag: boolean): string { return flag ? 'compact' : 'wide'; }\n",
            'src/p1.ts': "import { render } from './render';\nexport const one = render(true);\n",
            'src/p2.ts': "import { render } from './render';\nexport const two = render(true);\n",
        });
        expect(named((await review()).advisory, 'constant-argument')).toEqual([]);
    }, 60_000);
});
