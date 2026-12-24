import fs from 'fs';
import { execFileSync } from 'node:child_process';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../types/index.js';
import { runToolchain } from './toolchain.js';
import { compilerDiagnostics } from './typecheck-baseline.js';

let dir: string;
const config = (commands: Record<string, string> = {}) => ConfigSchema.parse({ version: 1, commands });

/** A fake installed tool: node logic plus the sh and .cmd shims npm would create. */
function tool(name: string, logic: string): void {
    const bin = path.join(dir, 'node_modules', '.bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, `${name}.js`), `const fs = require('fs'); const args = process.argv.slice(2);\nfs.appendFileSync(${JSON.stringify(path.join(dir, 'calls.log'))}, ${JSON.stringify(name)} + ' ' + args.join(' ') + '\\n');\n${logic}\n`);
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nexec node "$(dirname "$0")/${name}.js" "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, `${name}.cmd`), `@node "%~dp0\\${name}.js" %*\r\n`);
}
const calls = () => (fs.existsSync(path.join(dir, 'calls.log')) ? fs.readFileSync(path.join(dir, 'calls.log'), 'utf8') : '');

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolchain-'));
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src/a.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(dir, 'src/bad.ts'), 'BAD\n');
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('runToolchain', () => {
    it('reports every tool the project did not install as skipped, never downloading one', async () => {
        const results = await runToolchain(dir, ['src/a.ts'], config());
        expect(results.map(r => [r.tool, r.status])).toEqual([['format', 'skipped'], ['lint', 'skipped'], ['overlay', 'skipped'], ['typecheck', 'skipped'], ['test', 'skipped'], ['knip', 'skipped']]);
    });

    it("says a tool the project declares but has not installed could not run, naming the project's own install", async () => {
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ devDependencies: { eslint: '^9', typescript: '^5' } }));
        fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
        fs.mkdirSync(path.join(dir, 'node_modules')); // installed, but without these two
        const results = await runToolchain(dir, ['src/a.ts'], config());
        expect(results.map(r => [r.tool, r.status])).toEqual([['format', 'skipped'], ['lint', 'unavailable'], ['overlay', 'skipped'], ['typecheck', 'unavailable'], ['test', 'skipped'], ['knip', 'skipped']]);
        expect(results.find(r => r.tool === 'lint')!.command).toBe('eslint is in package.json but not installed; run `pnpm install` to have it check the change');
    });

    it("with no dependencies installed, runs none of the project's tools and says so once per tool, by the lockfile's install; a team's own command still runs", async () => {
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { typecheck: 'tsc' }, devDependencies: { eslint: '^9', typescript: '^5' } }));
        fs.writeFileSync(path.join(dir, 'yarn.lock'), '');
        const results = await runToolchain(dir, ['src/a.ts'], config({ test: 'node -e "process.exit(0)"' }));
        expect(results.map(r => [r.tool, r.status])).toEqual([['format', 'unavailable'], ['lint', 'unavailable'], ['overlay', 'unavailable'], ['typecheck', 'unavailable'], ['test', 'pass'], ['knip', 'unavailable']]);
        expect(results[0].command).toBe("the project's dependencies are not installed (no node_modules); run `yarn install` to have its own tools check the change");
        expect(calls()).toBe(''); // nothing was started
    });

    it('says a program that is not there could not run, rather than failing the change', async () => {
        const results = await runToolchain(dir, ['src/a.ts'], config({ typecheck: 'rigour-no-such-program --noEmit' }));
        expect(results.find(r => r.tool === 'typecheck')).toMatchObject({ status: 'unavailable', command: expect.stringContaining('rigour-no-such-program --noEmit could not run') });
    });

    it('keeps from the tools which repository a git hook runs for, so a test\'s own repository is not the real one', async () => {
        vi.stubEnv('GIT_DIR', path.join(dir, 'real.git'));
        fs.writeFileSync(path.join(dir, 'says.js'), "process.exit(Object.keys(process.env).some(name => name.startsWith('GIT_')) ? 1 : 0);");
        const results = await runToolchain(dir, ['src/a.ts'], config({ test: 'node says.js' })).finally(() => vi.unstubAllEnvs());
        expect(results.find(r => r.tool === 'test')!.status).toBe('pass');
    });

    it('says a program cmd.exe could not find could not run (Windows runs a program without .exe through cmd)', async () => {
        const script = path.join(dir, 'cmd-says.js');
        fs.writeFileSync(script, `process.stderr.write("'tsc' is not recognized as an internal or external command,\\r\\noperable program or batch file.\\r\\n"); process.exit(1);\n`);
        const results = await runToolchain(dir, ['src/a.ts'], config({ typecheck: `node ${script.replace(/\\/g, '/')} --noEmit` }));
        expect(results.find(r => r.tool === 'typecheck')).toMatchObject({ status: 'unavailable', command: expect.stringContaining("could not run: 'tsc' is not recognized") });
    });

    it('runs type-checked rules the project does not enable, blocking on changed lines only, with the project\'s own eslint and config', async () => {
        fs.writeFileSync(path.join(dir, 'eslint.config.js'), 'export default [];\n');
        fs.mkdirSync(path.join(dir, 'node_modules/typescript-eslint'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'node_modules/typescript-eslint/package.json'), '{"name":"typescript-eslint","main":"index.js"}');
        fs.writeFileSync(path.join(dir, 'node_modules/typescript-eslint/index.js'), 'module.exports = {};');
        const report = JSON.stringify([{ filePath: path.join(dir, 'src/a.ts'), messages: [
            { line: 2, column: 5, ruleId: '@typescript-eslint/no-unnecessary-condition', message: 'Unnecessary conditional, value is always truthy.' },
            { line: 9, column: 1, ruleId: '@typescript-eslint/no-floating-promises', message: 'Promises must be awaited.' },
        ] }]);
        tool('eslint', `if (args[0] === '--version') { console.log('v9.0.0'); process.exit(0); }\nif (args.includes('--format')) { console.log(${JSON.stringify(report)}); process.exit(1); }\nprocess.exit(0);`);
        const results = await runToolchain(dir, ['src/a.ts'], config(), { 'src/a.ts': new Set([1, 2, 3]) });
        const overlay = results.find(r => r.tool === 'overlay')!;
        expect(overlay).toMatchObject({ status: 'fail', lines: ['src/a.ts:2:5 @typescript-eslint/no-unnecessary-condition: Unnecessary conditional, value is always truthy.'] });
        expect(overlay.command).toContain('1 on changed lines, 1 pre-existing (not blocking)');
        const call = calls().split('\n').find(line => line.includes('--format json'))!;
        expect(call).toMatch(/eslint --config \S+eslint\.overlay\.config\.mjs --no-warn-ignored --format json src\/a\.ts/);
        expect(fs.readdirSync(dir)).not.toContain('eslint.overlay.config.mjs'); // never written into the repository
        // Nothing on a changed line: pass, backlog counted.
        const clean = await runToolchain(dir, ['src/a.ts'], config(), { 'src/a.ts': new Set([7]) });
        expect(clean.find(r => r.tool === 'overlay')).toMatchObject({ status: 'pass', command: expect.stringContaining('0 on changed lines, 2 pre-existing') });
    });

    it('runs knip when the project installs it, and reports only what is in the changed files', async () => {
        const report = JSON.stringify({ files: [path.join(dir, 'src/dead.ts'), 'src/elsewhere.ts'], issues: [
            { file: 'src/a.ts', exports: [{ name: 'spare', line: 3, col: 1 }], types: [{ name: 'Spare', line: 4, col: 1 }] },
            { file: 'src/other.ts', exports: [{ name: 'old', line: 1, col: 1 }], types: [] },
        ] });
        tool('knip', `console.log(${JSON.stringify(report)}); process.exit(1);`);
        fs.writeFileSync(path.join(dir, 'src/dead.ts'), 'export const dead = 1;\n');
        const results = await runToolchain(dir, ['src/a.ts', 'src/dead.ts'], config());
        expect(results.find(r => r.tool === 'knip')).toMatchObject({ status: 'fail', lines: ['src/dead.ts: nothing imports or runs this file', 'src/a.ts:3: unused export spare', 'src/a.ts:4: unused export Spare'] });
        expect(calls()).toContain('knip --production --no-progress --reporter json');
    });

    it('runs the formatter on changed files only and reports what it said', async () => {
        tool('prettier', "const bad = args.filter(a => a.endsWith('.ts') && fs.readFileSync(a, 'utf8').includes('BAD'));\nif (bad.length) { console.log('[warn] ' + bad.join(' ')); process.exit(1); }");
        const [format] = await runToolchain(dir, ['src/a.ts', 'src/bad.ts', 'src/gone.ts'], config());
        expect(format).toMatchObject({ tool: 'format', status: 'fail' });
        expect(format.output).toContain('src/bad.ts');
        expect(calls()).toContain('prettier --check --ignore-unknown src/a.ts src/bad.ts');
        expect(calls()).not.toContain('gone.ts');
    });

    it('quiets ESLint 9 about ignored files, and runs a tool set under commands: as that command, whose failure fails the push', async () => {
        tool('eslint', "if (args[0] === '--version') { console.log('v9.1.0'); process.exit(0); }");
        tool('prettier', 'process.exit(0);');
        const results = await runToolchain(dir, ['src/a.ts'], config({ format: 'node -e "process.exit(4)"', test: 'node -e "process.exit(0)"' }));
        expect(results.find(r => r.tool === 'lint')).toMatchObject({ status: 'pass' });
        expect(calls()).toContain('eslint --max-warnings=0 --no-warn-ignored src/a.ts');
        expect(results.find(r => r.tool === 'format')).toMatchObject({ status: 'fail', command: expect.stringContaining('node -e') });
        expect(calls()).not.toContain('prettier'); // the team's command replaces the detected tool
        expect(results.find(r => r.tool === 'test')).toMatchObject({ status: 'pass' });
    });

    it("uses the project's own check script for types, and never hands a tool Rigour's own files", async () => {
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { check: 'node -e "process.exit(3)"' } }));
        tool('prettier', 'process.exit(0);');
        const results = await runToolchain(dir, ['src/a.ts', '.rigour/scan-cache.json', 'rigour-report.json'], config());
        expect(results.find(r => r.tool === 'typecheck')).toMatchObject({ status: 'fail', command: expect.stringContaining('npm') });
        expect(calls()).toContain('prettier --check --ignore-unknown src/a.ts\n');
    });

    it("runs the check script with the package manager the lockfile names, never npm in a pnpm repository", async () => {
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { typecheck: 'node -e "process.exit(3)"' } }));
        fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
        const typecheck = (await runToolchain(dir, ['src/a.ts'], config())).find(r => r.tool === 'typecheck')!;
        expect(typecheck).toMatchObject({ status: 'fail', command: 'pnpm run --silent typecheck' });
    });

    it('finds svelte-check by its binary, generating SvelteKit types first, with no svelte.config file', async () => {
        tool('svelte-kit', 'process.exit(0);');
        tool('svelte-check', 'process.exit(0);');
        fs.writeFileSync(path.join(dir, 'tsconfig.json'), '{}');
        const typecheck = (await runToolchain(dir, ['src/a.ts'], config())).find(r => r.tool === 'typecheck')!;
        expect(typecheck).toMatchObject({ status: 'pass', command: expect.stringContaining('svelte-check') });
        expect(calls().indexOf('svelte-kit sync')).toBeLessThan(calls().indexOf('svelte-check'));
    });

    it('reports an installed root compiler without a TypeScript project accurately', async () => {
        fs.writeFileSync(path.join(dir, 'package.json'), '{"devDependencies":{"typescript":"^5"}}');
        tool('tsc', 'process.exit(7)');
        const typecheck = (await runToolchain(dir, ['src/a.ts'], config())).find(r => r.tool === 'typecheck');
        expect(typecheck).toMatchObject({ status: 'skipped', command: expect.stringContaining('no tsconfig.json') });
        expect(calls()).not.toContain('tsc');
    });

    it('falls back to tsc from an affected npm workspace with its own tsconfig', async () => {
        execFileSync('git', ['init', '-q'], { cwd: dir });
        fs.writeFileSync(path.join(dir, 'package.json'), '{"workspaces":["packages/*"]}');
        const pkg = path.join(dir, 'packages/app');
        fs.mkdirSync(pkg, { recursive: true });
        fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"app"}');
        fs.writeFileSync(path.join(pkg, 'tsconfig.json'), '{}');
        fs.writeFileSync(path.join(pkg, 'index.ts'), 'export const app = true;');
        tool('tsc', "if (!fs.existsSync('tsconfig.json')) process.exit(3);");
        const typecheck = (await runToolchain(dir, ['packages/app/index.ts'], config())).find(r => r.tool === 'typecheck');
        expect(typecheck).toMatchObject({ status: 'pass', command: 'packages/app: tsc --noEmit --pretty false' });
    });

    it('checks transitive workspace consumers without running unrelated packages', async () => {
        execFileSync('git', ['init', '-q'], { cwd: dir });
        fs.writeFileSync(path.join(dir, 'package.json'), '{"workspaces":["packages/*"]}');
        const projects = [
            { name: 'library' },
            { name: 'bridge', devDependencies: { '@local/library': 'workspace:*' } },
            { name: 'app', peerDependencies: { middle: 'npm:@local/bridge@*' } },
            { name: 'unrelated' },
        ];
        for (const { name, ...dependencies } of projects) {
            const pkg = path.join(dir, 'packages', name);
            fs.mkdirSync(pkg, { recursive: true });
            fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@local/' + name, ...dependencies }));
            fs.writeFileSync(path.join(pkg, 'tsconfig.json'), '{}');
            fs.writeFileSync(path.join(pkg, 'index.ts'), 'export {};');
        }
        tool('tsc', `if (['app', 'unrelated'].includes(require('path').basename(process.cwd()))) {
            console.log('index.ts(1,1): error TS2322: downstream regression');
            process.exit(2);
        }`);
        const typecheck = (await runToolchain(dir, ['packages/library/index.ts'], config())).find(r => r.tool === 'typecheck');
        expect(typecheck).toMatchObject({ status: 'fail', output: expect.stringContaining('downstream regression') });
        expect(typecheck?.command).toContain('packages/app: tsc');
        expect(typecheck?.command).toContain('packages/bridge: tsc');
        expect(typecheck?.command).toContain('packages/library: tsc');
        expect(typecheck?.command).not.toContain('packages/unrelated');
    });

    it('runs consumer checks when only a nested shared tsconfig changed', async () => {
        execFileSync('git', ['init', '-q'], { cwd: dir });
        fs.writeFileSync(path.join(dir, 'package.json'), '{"workspaces":["packages/*"]}');
        const app = path.join(dir, 'packages/app');
        fs.mkdirSync(app, { recursive: true });
        fs.mkdirSync(path.join(dir, 'config'));
        fs.writeFileSync(path.join(app, 'package.json'), '{"name":"app"}');
        fs.writeFileSync(path.join(app, 'tsconfig.json'), '{"extends":"../../config/tsconfig.base.json","include":["index.ts"]}');
        fs.writeFileSync(path.join(app, 'index.ts'), 'export const value: string = null;');
        const shared = 'config/tsconfig.base.json';
        fs.writeFileSync(path.join(dir, shared), '{"compilerOptions":{"strictNullChecks":true}}');
        tool('tsc', `if (JSON.parse(fs.readFileSync('../../config/tsconfig.base.json', 'utf8')).compilerOptions.strictNullChecks) {
            console.log('index.ts(1,14): error TS2322: null is not assignable to string');
            process.exit(2);
        }`);
        const typecheck = (await runToolchain(dir, [shared], config())).find(r => r.tool === 'typecheck');
        expect(typecheck).toMatchObject({
            status: 'fail', command: expect.stringContaining('packages/app: tsc'), output: expect.stringContaining('TS2322'),
        });
    });

    it('keeps pnpm 10 footer lines out of diagnostic identities', () => {
        const footer = ' ELIFECYCLE  Command failed with exit code 2.\n WARN   Local package.json exists, but node_modules missing, did you mean to install?';
        const old = 'src/a.ts(1,1): error TS2322: old problem';
        const added = 'src/bad.ts(1,1): error TS2322: new problem';
        const before = compilerDiagnostics({ exitCode: 2, stdout: old + '\n' + footer }, dir, dir);
        const after = compilerDiagnostics({ exitCode: 2, stdout: old + '\n' + added + '\n' + footer }, dir, dir);
        expect([...before?.values() ?? []]).toEqual([[old]]);
        expect([...after?.values() ?? []]).toEqual([[old], [added]]);
        expect([...after?.keys() ?? []].slice(0, 1)).toEqual([...before?.keys() ?? []]);
    });

    it('runs only the affected pnpm workspace script and compares diagnostics with its merge base', async () => {
        const app = 'packages/app';
        const other = 'packages/other';
        const file = app + '/index.ts';
        const write = (relative: string, content: string) => {
            fs.mkdirSync(path.dirname(path.join(dir, relative)), { recursive: true });
            fs.writeFileSync(path.join(dir, relative), content);
        };
        const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
        write('pnpm-workspace.yaml', 'packages: ["packages/*"]\n');
        write('package.json', '{"name":"fixture","devDependencies":{"typescript":"^5"}}');
        write(app + '/package.json', '{"name":"test-app","scripts":{"typecheck":"tsc --noEmit"}}');
        write(other + '/package.json', JSON.stringify({ name: 'test-other', scripts: { typecheck: 'node -e "process.exit(42)"' } }));
        write(file, 'old-error');
        tool('tsc', `const text = fs.readFileSync('index.ts', 'utf8');
            console.log('index.ts(1,7): error TS2322: old problem');
            if (text.includes('new-error')) console.log('index.ts(2,7): error TS2322: new problem');
            process.exit(2);`);
        git('init', '-q');
        write('.gitignore', 'node_modules/\n');
        git('add', '.');
        git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'baseline');
        const base = git('rev-parse', 'HEAD');
        const check = async () => (await runToolchain(dir, [file], config(), {}, base)).find(r => r.tool === 'typecheck')!;
        write(file, 'old-error\nchanged');
        const initial = await check();
        expect(initial, initial.output).toMatchObject({ status: 'pass', command: expect.stringContaining('1 pre-existing') });
        write(file, 'old-error\nnew-error');
        const regressed = await check();
        expect(regressed).toMatchObject({ status: 'fail', output: expect.stringContaining('new problem') });
        expect(regressed.output).not.toContain('old problem');
        expect(regressed.command).not.toContain(other);
        write('pnpm-lock.yaml', 'lockfileVersion: 9.0\n');
        git('add', 'pnpm-lock.yaml');
        expect(await check()).toMatchObject({ status: 'fail', output: expect.stringContaining('dependency inputs differ') });
    }, 60_000);

    it('runs a test file that failed in the parallel run again alone, so a timing flake passes', async () => {
        tool('vitest', "if (args[0] === 'related') { console.log(' FAIL  src/a.test.ts > flaky'); process.exit(1); }\nprocess.exit(0);");
        const test = (await runToolchain(dir, ['src/a.ts'], config())).find(r => r.tool === 'test')!;
        expect(test.status).toBe('pass');
        expect(test.command).toContain('flaky files passed alone: src/a.test.ts');
        expect(calls()).toContain('vitest run src/a.test.ts');
    });
});
