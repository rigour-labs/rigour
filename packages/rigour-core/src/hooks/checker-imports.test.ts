/**
 * The edit hook's import check: the same resolver as the review's hallucinated-imports gate, on the one file an agent
 * wrote. Nothing is fetched; a package is real when a manifest declares it, a workspace has it or it is installed.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import yaml from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runHookChecker } from './checker.js';

let repo: string;
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const check = async (rel: string, body: string) => {
    write(rel, body);
    const result = await runHookChecker({ cwd: repo, files: [rel] });
    const of = (entries: typeof result.failures | undefined) => (entries ?? []).filter(f => f.gate === 'hallucinated-imports').map(f => [f.line, f.message]);
    return { blocks: of(result.failures), notes: of(result.notes) };
};

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-imports-'));
    write('rigour.yml', yaml.stringify({ version: 1 }));
    write('pnpm-workspace.yaml', 'packages:\n  - "packages/*"\n');
    write('package.json', JSON.stringify({ name: 'root', private: true, devDependencies: { typescript: '^5.0.0' } }));
    write('packages/api/package.json', JSON.stringify({ name: '@acme/api', dependencies: { zod: '^3.0.0' } }));
    write('packages/shared/package.json', JSON.stringify({ name: '@acme/shared' }));
    execFileSync('git', ['init', '-q'], { cwd: repo });
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('the edit hook on imports', () => {
    it('blocks a made-up package that no package.json declares, a workspace has or node_modules installs', async () => {
        const result = await check('packages/api/src/index.ts', [
            "import { z } from 'zod';",
            "import ts from 'typescript';",
            "import { shared } from '@acme/shared';",
            "import { readFile } from 'fs/promises';",
            "import { magic } from 'zod-magic-validator';",
            "const lazy = await import('@acme/ai-sdk');",
        ].join('\n'));
        expect(result.blocks).toEqual([
            [5, "Import 'zod-magic-validator' does not resolve: Package 'zod-magic-validator' not in package.json dependencies or the lockfile"],
            [6, "Import '@acme/ai-sdk' does not resolve: Package '@acme/ai-sdk' not in package.json dependencies or the lockfile"],
        ]);
    });

    it('counts a package installed in node_modules, and one a tsconfig path alias maps to a file', async () => {
        write('node_modules/left-pad/package.json', JSON.stringify({ name: 'left-pad' }));
        write('tsconfig.json', JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@app/*': ['src/*'] } } }));
        write('src/util.ts', 'export const u = 1;\n');
        expect(await check('src/a.ts', "import pad from 'left-pad';\nimport { u } from '@app/util';\nimport { v } from '@app/nope';\n")).toEqual({
            blocks: [[3, "Import '@app/nope' does not resolve: Path alias '@app/nope' does not resolve to a project file"]],
            notes: [],
        });
    });

    it('never reports a module a runtime or bundler supplies by scheme', async () => {
        expect(await check('src/worker.ts', [
            "import { connect } from 'cloudflare:sockets';",
            "import { EmailMessage } from 'cloudflare:email';",
            "import fs from 'node:fs';",
            "import { Database } from 'bun:sqlite';",
            "import { join } from 'jsr:@std/path';",
            "import chalk from 'npm:chalk@5';",
            "import { registerSW } from 'virtual:pwa-register';",
            "import { getCollection } from 'astro:content';",
        ].join('\n'))).toEqual({ blocks: [], notes: [] });
    });

    it('resolves a relative import without its query or hash, against a file the change adds', async () => {
        write('src/table.csv', 'a,b\n');
        expect(await check('src/data.ts', "import url from './table.csv?url&no-inline';\nimport raw from './table.csv#x';\nimport gone from './gone.csv?url';\n")).toEqual({
            blocks: [[3, "Import './gone.csv?url' does not resolve to an existing file"]],
            notes: [],
        });
    });

    it('notes, never blocks, an import into build output that is not built here', async () => {
        expect(await check('types/plugin.d.ts', "import type { Plugin } from '../dist/index.js';\nexport type P = Plugin;\n")).toEqual({
            blocks: [],
            notes: [[1, "Import '../dist/index.js' could not be checked: it points into dist/, build output that is not checked in; build the project to check it"]],
        });
    });

    it('checks nothing when the team turns the gate off', async () => {
        write('rigour.yml', yaml.stringify({ version: 1, gates: { hallucinated_imports: { enabled: false } } }));
        expect(await check('src/a.ts', "import { magic } from 'zod-magic-validator';\nimport { gone } from './gone';\n")).toEqual({ blocks: [], notes: [] });
    });
});
