import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigSchema } from '../types/index.js';
import { readiness } from './readiness.js';
import { reviewChange } from './review.js';

/**
 * An enforcing review installs nothing from the pull request, so the checkout has no node_modules. What could only be
 * checked against installed packages says so, or reads the lockfile instead; nothing declared is reported missing,
 * and nothing that was not judged reads as a pass.
 */
let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const config = ConfigSchema.parse({ version: 1, gates: { unused_exports: { enabled: false }, orphan_files: { enabled: false } } });
const LOCK = {
    name: 'fixture', lockfileVersion: 3, requires: true,
    packages: {
        '': { name: 'fixture', dependencies: { 'left-pad': '^1.3.0', '@acme/db': '^2.0.0' } },
        'node_modules/left-pad': { version: '1.3.0' },
        'node_modules/@acme/db': { version: '2.0.0' },
        'node_modules/@acme/db/node_modules/pg-wire': { version: '1.0.0' },
        'node_modules/transitive-dep': { version: '4.0.0' },
    },
};

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'no-node-modules-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    write('package.json', JSON.stringify({ name: 'fixture', dependencies: { 'left-pad': '^1.3.0', '@acme/db': '^2.0.0' }, devDependencies: { typescript: '^5.0.0' } }));
    write('package-lock.json', JSON.stringify(LOCK));
    write('tsconfig.json', '{"compilerOptions":{"strict":true,"module":"esnext","target":"es2022","moduleResolution":"bundler"},"include":["src"]}\n');
    write('src/main.ts', 'export const main = 1;\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feature');
});
afterEach(() => { fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

const independent = async () => {
    git('add', '-A');
    git('commit', '-qm', 'change');
    return reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, typed: true, trustedRef: 'main' });
};
const imports = (result: Awaited<ReturnType<typeof reviewChange>>) => [...result.findings, ...result.advisory].filter(f => f.id === 'hallucinated-imports');

describe('an independent review of a checkout with no node_modules', () => {
    it('never reports a declared or a locked package as missing, and still blocks one that exists nowhere', async () => {
        write('src/use.ts', [
            "import pad from 'left-pad';",
            "import { connect } from '@acme/db';",
            "import wire from 'pg-wire';",
            "import dep from 'transitive-dep';",
            "import made from 'invented-helper-pkg';",
            'export const use = [pad, connect, wire, dep, made];',
            '',
        ].join('\n'));
        const result = await independent();
        const found = imports(result);
        expect(found).toHaveLength(1);
        expect(found[0].details).toContain("invented-helper-pkg' — Package 'invented-helper-pkg' not in package.json dependencies or the lockfile");
        for (const name of ['left-pad', '@acme/db', 'pg-wire', 'transitive-dep']) expect(found[0].details).not.toContain(`'${name}'`);
        expect(result.findings.some(f => f.id === 'hallucinated-imports')).toBe(true);
    }, 60_000);

    it('notes, never blocks, a bare import that may be a path alias from a tsconfig package that is not installed', async () => {
        write('tsconfig.json', '{"extends":"@acme/tsconfig/base.json","include":["src"]}\n');
        write('src/use.ts', "import { db } from '@app/db';\nexport const use = db;\n");
        const result = await independent();
        expect(result.findings.filter(f => f.id === 'hallucinated-imports')).toEqual([]);
        const note = imports(result)[0];
        expect(note.details).toContain('the tsconfig extends @acme/tsconfig/base.json, which is not installed');
        expect(note.severity).toBe('low');
    }, 60_000);

    it('reports the typed checks as not judged, with the reason, never as a pass or a crash', async () => {
        write('src/use.ts', 'export interface Row { id: string; note?: string }\nexport const row: Row = { id: "a", note: "b" };\n');
        const result = await independent();
        expect(result.report?.summary.redundancy).toBe('SKIP');
        expect(result.typedNotJudged).toContain("the project's dependencies are not installed");
        expect(result.gateErrors).not.toContain('typed-checks-unavailable');
        expect(result.status).not.toBe('ERROR');
        const row = readiness({ review: result, reviewerAsked: false }).coverage.find(r => r.category === 'checks' && r.item === 'redundancy');
        expect(row).toMatchObject({ state: 'not verified', detail: expect.stringContaining('not judged') });
    }, 60_000);

    it('on a project that declares no dependencies, still runs the typed checks', async () => {
        write('package.json', JSON.stringify({ name: 'fixture' }));
        write('src/use.ts', 'export const use = 1;\n');
        const result = await independent();
        expect(result.report?.summary.redundancy).toBe('PASS');
        expect(result.typedNotJudged).toBeUndefined();
    }, 60_000);
});
