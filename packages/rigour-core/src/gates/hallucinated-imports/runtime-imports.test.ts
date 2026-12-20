import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mustFix } from '../../review/quiet.js';
import { HallucinatedImportsGate } from './index.js';

// Real files, no mocks: each case is the smallest repository that shows it.
let repo: string;
const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); fs.writeFileSync(path.join(repo, file), text); };
const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
const run = async (files: string[]) => new HallucinatedImportsGate({ enabled: true }).run({ cwd: repo, patterns: files });
/** Each finding as [title, line, block or note]. */
const found = async (files: string[]) => (await run(files)).map(f => [f.title, f.line, mustFix(f) ? 'block' : 'note']);

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-imports-'));
    write('package.json', JSON.stringify({ name: 'app', dependencies: { astro: '^5.0.0' } }));
});
afterEach(() => { fs.rmSync(repo, { recursive: true, force: true }); });

describe('modules a runtime or bundler supplies by scheme', () => {
    it('are never missing packages: cloudflare:, node:, bun:, deno:, npm:, jsr:, virtual:, astro: and URL imports', async () => {
        write('src/worker.ts', [
            "import { connect } from 'cloudflare:sockets';",
            "import { EmailMessage } from 'cloudflare:email';",
            "import { env } from 'cloudflare:workers';",
            "import fs from 'node:fs/promises';",
            "import { Database } from 'bun:sqlite';",
            "import { test } from 'bun:test';",
            "import express from 'npm:express@4';",
            "import { join } from 'jsr:@std/path';",
            "import { registerSW } from 'virtual:pwa-register';",
            "import { getCollection } from 'astro:content';",
            "import { serve } from 'https://deno.land/std/http/server.ts';",
            "import 'made-up-runtime-helper';",
        ].join('\n'));
        expect(await found(['src/worker.ts'])).toEqual([["Import 'made-up-runtime-helper' does not resolve", 12, 'block']]);
    });
});

describe('a relative import with a bundler query or hash', () => {
    it('resolves the file without its query, whatever its kind, a file the change adds included', async () => {
        git('init', '-q');
        write('src/data.ts', [
            "import tableUrl from './table.csv?url&no-inline';",
            "import raw from './notes.txt?raw#top';",
            "import worker from './worker.ts?worker';",
            "import gone from './missing.csv?url';",
        ].join('\n'));
        // Never committed: the change adds them.
        write('src/table.csv', 'a,b\n1,2\n');
        write('src/notes.txt', 'hello\n');
        write('src/worker.ts', 'export {};\n');
        expect(await found(['src/data.ts'])).toEqual([["Import './missing.csv?url' does not resolve", 4, 'block']]);
    });
});

describe('a relative import into build output', () => {
    it('is a note when the output folder is not there, or git ignores it, and blocks when the folder is source git tracks', async () => {
        git('init', '-q');
        write('.gitignore', '.svelte-kit/\n');
        write('.svelte-kit/ambient.d.ts', 'export {};\n');
        write('build/tasks.ts', 'export const tasks = 1;\n');
        git('add', '-A');
        write('types/plugin.d.ts', "import type { Plugin } from '../dist/index.js';\nexport type P = Plugin;\n");
        write('src/app.ts', [
            "import type { Route } from '../.svelte-kit/types/route';",
            "import { missing } from '../build/missing';",
            "import { tasks } from '../build/tasks';",
        ].join('\n'));
        expect(await found(['types/plugin.d.ts', 'src/app.ts'])).toEqual([
            ["Import '../.svelte-kit/types/route' could not be checked", 1, 'note'],
            ["Import '../build/missing' does not resolve", 2, 'block'],
            ["Import '../dist/index.js' could not be checked", 1, 'note'],
        ]);
        const notes = (await run(['types/plugin.d.ts'])).map(f => f.hint);
        expect(notes).toEqual([expect.stringContaining('it points into dist/, build output that is not checked in')]);
    });
});

describe('what a finding names', () => {
    it('is one finding per import, naming the specifier as written, its file and its line', async () => {
        write('src/a.ts', "import { x } from 'left-padd';\nexport const y = 1;\nimport { z } from './nope.js?inline';\n");
        const failures = await run(['src/a.ts']);
        expect(failures.map(f => ({ title: f.title, file: f.files?.[0], line: f.line, lines: f.lines }))).toEqual([
            { title: "Import 'left-padd' does not resolve", file: 'src/a.ts', line: 1, lines: [1] },
            { title: "Import './nope.js?inline' does not resolve", file: 'src/a.ts', line: 3, lines: [3] },
        ]);
        expect(failures[0].hint).toContain("'left-padd' (src/a.ts:1) does not resolve: Package 'left-padd' not in package.json dependencies");
        expect(failures[1].hint).toContain("'./nope.js?inline' (src/a.ts:3) does not resolve: File not found: ./nope.js");
        // A single import keeps the details it always had, so a dismissal of it still holds.
        expect(failures[0].details).toBe("Hallucinated imports in src/a.ts:\n  L1: import 'left-padd' — Package 'left-padd' not in package.json dependencies or the lockfile");
    });
});

describe('a made-up package', () => {
    it('blocks unless the nearest package.json, the workspace root or a workspace package declares it, or it is a built-in', async () => {
        write('pnpm-workspace.yaml', 'packages:\n  - "packages/*"\n');
        write('package.json', JSON.stringify({ name: 'root', private: true, devDependencies: { vitest: '^3.0.0' } }));
        write('packages/api/package.json', JSON.stringify({ name: '@acme/api', dependencies: { zod: '^3.0.0' } }));
        write('packages/shared/package.json', JSON.stringify({ name: '@acme/shared' }));
        write('packages/api/src/index.ts', [
            "import { z } from 'zod';",
            "import { describe } from 'vitest';",
            "import { shared } from '@acme/shared';",
            "import path from 'path';",
            "import { magic } from 'zod-magic-validator';",
            "import { ai } from '@acme/ai-sdk';",
        ].join('\n'));
        expect(await found(['packages/api/src/index.ts'])).toEqual([
            ["Import 'zod-magic-validator' does not resolve", 5, 'block'],
            ["Import '@acme/ai-sdk' does not resolve", 6, 'block'],
        ]);
    });
});
