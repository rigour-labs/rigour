import { execFileSync } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CI_MARKERS } from '../../telemetry/telemetry.js';
import { ConfigSchema } from '../../types/index.js';
import { reviewChange } from '../review.js';

/**
 * A checkout's node_modules is the change's code (a fork can commit one): an independent review or one in CI must not
 * load its `typescript` into Rigour, nor run its `svelte-kit`. On a person's own machine both still run, as before.
 */
let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const write = (rel: string, body: string, mode?: number) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body, mode ? { mode } : undefined);
};
const config = ConfigSchema.parse({ version: 1, gates: { unused_exports: { enabled: false }, orphan_files: { enabled: false } } });
const realTypescript = createRequire(import.meta.url).resolve('typescript');
const TS_MARKER = 'typescript-loaded';
const SYNC_MARKER = 'svelte-kit-ran';
const ran = (marker: string) => fs.existsSync(path.join(repo, marker));
const saved = Object.fromEntries(CI_MARKERS.map(name => [name, process.env[name]]));

beforeEach(() => {
    // Not CI unless a test says so, whichever runner runs these tests.
    for (const name of CI_MARKERS) delete process.env[name];
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'typed-trust-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    write('package.json', '{"name":"fixture","devDependencies":{"typescript":"*"}}\n');
    // Installed, not committed: a node_modules the pull request commits is not read at all in these reviews
    // (no-node-modules.test.ts); this one stands for what an install could leave.
    write('.gitignore', 'node_modules\n');
    // The planted compiler works (it is the real one underneath), so only the marker tells whether it was loaded.
    write('node_modules/typescript/package.json', '{"name":"typescript","main":"index.js"}\n');
    write('node_modules/typescript/index.js', `require('fs').writeFileSync(${JSON.stringify(path.join(repo, TS_MARKER))}, '');\nmodule.exports = require(${JSON.stringify(realTypescript)});\n`);
    write('node_modules/.bin/svelte-kit', `#!/bin/sh\ntouch "${path.join(repo, SYNC_MARKER)}"\nexit 1\n`, 0o755);
    write('tsconfig.json', '{"compilerOptions":{"strict":true,"module":"esnext","target":"es2022","moduleResolution":"bundler","skipLibCheck":true},"include":["src"]}\n');
    write('src/main.ts', 'export const main = 1;\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feature');
    write('src/main.ts', 'export const main = 2;\n');
    git('commit', '-qam', 'change');
});
afterEach(() => {
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const review = (trustedRef?: string) => reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, typed: true, ...(trustedRef ? { trustedRef } : {}) });
const sveltekit = () => {
    write('tsconfig.json', '{"extends":"./.svelte-kit/tsconfig.json","compilerOptions":{"strict":true},"include":["src"]}\n');
    git('commit', '-qam', 'sveltekit');
};

describe('the typed checks on a checkout whose code must not run', () => {
    it('an independent review builds the program with Rigour\'s own compiler, never the checkout\'s', async () => {
        const result = await review('main');
        expect(ran(TS_MARKER)).toBe(false);
        expect(result.report?.summary.redundancy).toBe('PASS');
        expect(result.typedError).toBeUndefined();
    }, 60_000);

    it('in CI, the same', async () => {
        process.env.GITHUB_ACTIONS = 'true';
        const result = await review();
        expect(ran(TS_MARKER)).toBe(false);
        expect(result.report?.summary.redundancy).toBe('PASS');
    }, 60_000);

    it('never runs the checkout\'s svelte-kit: the typed checks are a gate error that says why, never a pass', async () => {
        sveltekit();
        for (const run of [() => review('main'), () => { process.env.GITHUB_ACTIONS = 'true'; return review(); }]) {
            const result = await run();
            expect(ran(SYNC_MARKER)).toBe(false);
            expect(ran(TS_MARKER)).toBe(false);
            expect(result.typedNotRun).toContain('never runs the project\'s code');
            expect(result.typedNotRun).toMatch(/gates\.redundancy\.enabled: false in the base branch's rigour\.yml, or run svelte-kit sync in a separate job with no secrets/);
            expect(result.gateErrors).toContain('typed-checks-unavailable');
            expect(result.status).toBe('ERROR');
            expect(result.report?.summary.redundancy).toBeUndefined();
        }
    }, 60_000);

    it('on a person\'s own machine, still uses the project\'s compiler', async () => {
        await review();
        expect(ran(TS_MARKER)).toBe(true);
    }, 60_000);

    // Windows: the planted bin is a sh script, which Windows cannot execute, and Node refuses to spawn a .cmd shim without a shell.
    it.skipIf(process.platform === 'win32')('on a person\'s own machine, still runs its svelte-kit sync (not on Windows: a sh bin cannot run there)', async () => {
        sveltekit();
        await review();
        expect(ran(SYNC_MARKER)).toBe(true);
    }, 60_000);

    it('with the bundled compiler, leaves out an option it does not know and says so; other config errors still block', async () => {
        const tsconfig = (extra: string) => {
            write('tsconfig.json', `{"compilerOptions":{"strict":true,"skipLibCheck":true,${extra}},"include":["src"]}\n`);
            git('commit', '-qam', 'tsconfig');
        };
        tsconfig('"madeUpFutureOption":true');
        const result = await review('main');
        expect(result.gateErrors).toEqual([]);
        expect(result.report?.summary.redundancy).toBe('PASS');
        expect(result.hints.join('\n')).toMatch(/left out compiler option madeUpFutureOption: Rigour's bundled TypeScript \d/);
        // On a person's own machine the project's compiler judges its own tsconfig, as before: an unknown option is an error.
        expect((await review()).gateErrors).toContain('typed-checks-unavailable');
        tsconfig('"madeUpFutureOption":true,"target":"es1999"');
        const invalid = await review('main');
        expect(invalid.gateErrors).toContain('typed-checks-unavailable');
        expect(invalid.typedError).toMatch(/--target/);
    }, 60_000);
});
