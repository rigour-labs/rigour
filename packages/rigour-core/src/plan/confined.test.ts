/** What a proof run is kept from: secrets always; other folders, the network and logins where the system can. */
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { confined, KEPT_FROM, UNCONFINED } from './confined.js';
import { runnerFor, runTests } from './plan-runners.js';

const folder = (name: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `rigour-${name}-`)));
const write = (root: string, file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
};

const CONFINES = confined({ bin: 'node', args: [] }, { root: os.tmpdir(), top: '/', cwd: os.tmpdir(), tmp: os.tmpdir() }) !== undefined;

afterEach(() => vi.unstubAllEnvs());

describe('a proof run', () => {
    it('is given no secret, and a temporary folder of its own', async () => {
        vi.stubEnv('DEPLOY_TOKEN', 'x'.repeat(12));
        vi.stubEnv('PLAIN_SETTING', 'kept');
        const root = folder('env');
        write(root, 'a.test.mjs', "import test from 'node:test';\ntest('sees', () => { throw new Error(JSON.stringify([process.env.DEPLOY_TOKEN ?? null, process.env.PLAIN_SETTING, process.env.TMPDIR])); });\n");
        const ran = await runTests({ name: 'node', dir: '' }, { top: root, root }, ['a.test.mjs'], 30_000, true);
        const said = 'files' in ran ? ran.files.get('a.test.mjs')!.tests[0].message : '';
        expect(said).toContain('null');
        expect(said).toContain('kept');
        expect(said).toMatch(/rigour-tests-/);
    }, 60_000);

    it.runIf(!CONFINES)('is not started by Rigour itself where nothing can confine it, only by a person', async () => {
        const root = folder('open');
        write(root, 'a.test.mjs', "import test from 'node:test';\nimport fs from 'node:fs';\ntest('ran', () => fs.writeFileSync('ran', ''));\n");
        const run = (byPerson: boolean) => runTests({ name: 'node', dir: '' }, { top: root, root }, ['a.test.mjs'], 30_000, byPerson);
        expect(await run(false)).toEqual(UNCONFINED);
        expect(fs.existsSync(path.join(root, 'ran'))).toBe(false);
        await run(true);
        expect(fs.existsSync(path.join(root, 'ran'))).toBe(true);
    }, 60_000);

    it.runIf(process.platform === 'linux')('that the system refuses to confine, as inside another sandbox, is not run open: it is said and tried again', async () => {
        const root = folder('nested');
        write(root, 'a.test.mjs', "import test from 'node:test';\nimport fs from 'node:fs';\ntest('ran', () => fs.writeFileSync('ran', ''));\n");
        fs.writeFileSync(path.join(root, 'bwrap'), '#!/bin/sh\nfor last; do :; done\n[ "$last" = true ] && exit 0\necho "bwrap: setting up uid map: Permission denied" >&2\nexit 1\n', { mode: 0o755 });
        vi.stubEnv('PATH', `${root}${path.delimiter}${process.env.PATH}`);
        vi.resetModules();
        const nested = await import('./plan-runners.js');
        expect(await nested.runTests({ name: 'node', dir: '' }, { top: root, root }, ['a.test.mjs'], 30_000)).toEqual({ notRun: 'node gave no result: bwrap: setting up uid map: Permission denied', again: true });
        expect(fs.existsSync(path.join(root, 'ran'))).toBe(false);
    }, 60_000);

    it('names what it may write, and hides logins', () => {
        const [work, home] = [folder('work'), folder('home')];
        fs.mkdirSync(path.join(home, '.ssh'));
        const login = fs.realpathSync.native(path.join(home, '.ssh'));
        vi.stubEnv('HOME', home);
        vi.stubEnv('USERPROFILE', home);
        const at = { root: work, top: folder('top'), cwd: work, tmp: work };
        const mac = confined({ bin: 'node', args: ['--test'] }, at, 'darwin')!;
        expect(mac.args[1]).toContain(`(deny file-read* (subpath ${JSON.stringify(login)}))`);
        expect(mac.args.slice(-2)).toEqual(['node', '--test']);
        const args = confined({ bin: 'node', args: ['--test'] }, at, 'linux')!.args.join(' ');
        expect(args).toContain('--unshare-net');
        expect(args).toContain('--ro-bind / /');
        expect(args).toContain(`--bind ${fs.realpathSync.native(work)} ${fs.realpathSync.native(work)}`);
        expect(args).toContain(`--tmpfs ${login}`);
    });

    it('hides what is beside a worktree in an agent\'s own folder, not the worktree, and only reads the checkout itself', () => {
        const home = fs.realpathSync.native(folder('home'));
        vi.stubEnv('HOME', home);
        vi.stubEnv('USERPROFILE', home);
        const top = path.join(home, '.codex', 'worktrees', 'shop');
        write(home, '.codex/auth.json', '{}');
        write(top, '.venv/bin/python', '');
        write(home, '.codex/worktrees/other/a.ts', '');
        const tmp = fs.realpathSync.native(folder('tmp'));
        const args = confined({ bin: 'node', args: [] }, { root: top, top, cwd: top, tmp }, 'linux')!.args.join(' ');
        expect(args).toContain(`--ro-bind ${os.devNull} ${path.join(home, '.codex', 'auth.json')}`);
        expect(args).toContain(`--tmpfs ${path.join(home, '.codex', 'worktrees', 'other')}`);
        expect(args).not.toContain(`--tmpfs ${path.join(home, '.codex')} `);
        expect(args).not.toContain(`--bind ${top}`);
        expect(args).toContain(`--bind ${tmp} ${tmp}`);
    });

    it.runIf(process.env.RIGOUR_TEST_CONFINES)('is confined on a machine that is said to have what it takes', () => {
        expect(CONFINES).toBe(true);
    });

    it.runIf(CONFINES)('writes only in its folders and reaches only this machine', async () => {
        const [root, tmp, elsewhere] = [folder('root'), folder('tmp'), folder('elsewhere')];
        const script = `const fs = require('fs'), net = require('net');
            const can = file => { try { fs.writeFileSync(file, 'x'); return true; } catch (e) { return e.code; } };
            const reach = to => new Promise(said => { const s = net.connect({ timeout: 3000, ...to }); s.on('connect', () => said('connected')).on('error', e => said(e.code)).on('timeout', () => said('timeout')); });
            const own = net.createServer(c => c.end()).listen(0, async () => {
                console.log(JSON.stringify([can(${JSON.stringify(path.join(root, 'in'))}), can(${JSON.stringify(path.join(tmp, 'in'))}), can(${JSON.stringify(path.join(elsewhere, 'out'))}),
                    await reach({ host: '1.1.1.1', port: 443 }), await reach({ host: 'example.com', port: 443 }), await reach({ host: '127.0.0.1', port: own.address().port })]));
                process.exit(0);
            });`;
        const command = confined({ bin: process.execPath, args: ['-e', script] }, { root, top: elsewhere, cwd: root, tmp })!;
        const run = spawnSync(command.bin, command.args, { cwd: root, encoding: 'utf8', timeout: 30_000 });
        const [inRoot, inTmp, outside, network, named, own] = JSON.parse(run.stdout || `["${run.stderr.replace(/\W/g, ' ')}"]`);
        expect([inRoot, inTmp]).toEqual([true, true]);
        expect(outside).toMatch(KEPT_FROM);
        expect(network).toMatch(KEPT_FROM);
        expect(named).toMatch(KEPT_FROM);
        expect(own).toBe('connected');
        expect(fs.existsSync(path.join(elsewhere, 'out'))).toBe(false);
    }, 60_000);
});

describe('the runner of a test', () => {
    it('is the one its own package declares, before one installed above it', () => {
        const top = folder('workspace');
        write(top, 'package.json', '{"name":"all","devDependencies":{"vitest":"^3.0.0"}}');
        write(top, 'packages/old/package.json', '{"name":"old","devDependencies":{"jest":"^29.0.0"}}');
        write(top, 'packages/old/a.test.js', "test('a', () => {});\n");
        write(top, 'packages/new/package.json', '{"name":"new"}');
        write(top, 'packages/new/a.test.js', "test('a', () => {});\n");
        for (const name of ['vitest', 'jest']) for (const ending of ['', '.cmd']) write(top, `node_modules/.bin/${name}${ending}`, '');
        expect(runnerFor(top, 'packages/old/a.test.js')).toEqual({ name: 'jest', dir: 'packages/old' });
        expect(runnerFor(top, 'packages/new/a.test.js')).toEqual({ name: 'vitest', dir: 'packages/new' });
        write(top, 'packages/other/package.json', '{"name":"other","devDependencies":{"mocha":"^10.0.0"}}');
        write(top, 'packages/other/a.test.js', "describe('a', () => {});\n");
        expect(runnerFor(top, 'packages/other/a.test.js')).toEqual({ notRun: 'its package tests with mocha, which Rigour does not run' });
    });

    it('is Python\'s where the Python project starts', () => {
        const top = folder('services');
        write(top, 'backend/pyproject.toml', '');
        write(top, 'backend/tests/unit/test_a.py', '');
        write(top, 'tools/test_b.py', '');
        expect(runnerFor(top, 'backend/tests/unit/test_a.py')).toEqual({ name: 'python', dir: 'backend' });
        expect(runnerFor(top, 'tools/test_b.py')).toEqual({ name: 'python', dir: '' });
    });
});
