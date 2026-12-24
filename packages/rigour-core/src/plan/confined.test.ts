/** What a proof run is kept from: secrets always; other folders, the network and logins where the system can. */
import { spawnSync } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { confined, KEPT_FROM } from './confined.js';
import { runnerFor, runTests } from './plan-runners.js';

const folder = (name: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `rigour-${name}-`)));
const write = (root: string, file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
};

const CONFINES = confined({ bin: 'node', args: [] }, { root: os.tmpdir(), cwd: os.tmpdir(), tmp: os.tmpdir() }).bin !== 'node';

afterEach(() => vi.unstubAllEnvs());

describe('a proof run', () => {
    it('is given no secret, and a temporary folder of its own', async () => {
        vi.stubEnv('DEPLOY_TOKEN', 'x'.repeat(12));
        vi.stubEnv('PLAIN_SETTING', 'kept');
        const root = folder('env');
        write(root, 'a.test.mjs', "import test from 'node:test';\ntest('sees', () => { throw new Error(JSON.stringify([process.env.DEPLOY_TOKEN ?? null, process.env.PLAIN_SETTING, process.env.TMPDIR])); });\n");
        const ran = await runTests({ name: 'node', dir: '' }, { top: root, root }, ['a.test.mjs'], 30_000);
        const said = 'files' in ran ? ran.files.get('a.test.mjs')!.tests[0].message : '';
        expect(said).toContain('null');
        expect(said).toContain('kept');
        expect(said).toMatch(/rigour-tests-/);
    }, 60_000);

    it('names what it may write, and hides logins', () => {
        const [work, home] = [folder('work'), folder('home')];
        const login = path.join(home, '.ssh');
        fs.mkdirSync(login);
        vi.stubEnv('HOME', home);
        vi.stubEnv('USERPROFILE', home);
        const at = { root: work, cwd: work, tmp: work };
        const mac = confined({ bin: 'node', args: ['--test'] }, at, 'darwin');
        expect(mac.args[1]).toContain(`(deny file-read* (subpath ${JSON.stringify(login)}))`);
        expect(mac.args.slice(-2)).toEqual(['node', '--test']);
        const args = confined({ bin: 'node', args: ['--test'] }, at, 'linux').args.join(' ');
        expect(args).toContain('--unshare-net');
        expect(args).toContain('--ro-bind / /');
        expect(args).toContain(`--bind ${work} ${work}`);
        expect(args).toContain(`--tmpfs ${login}`);
    });

    it.runIf(CONFINES)('writes only in its folders and reaches only this machine', async () => {
        const [root, tmp, elsewhere] = [folder('root'), folder('tmp'), folder('elsewhere')];
        const server = net.createServer(socket => socket.end()).listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        const script = `const fs = require('fs'), net = require('net');
            const can = file => { try { fs.writeFileSync(file, 'x'); return true; } catch (e) { return e.code; } };
            const out = [can(${JSON.stringify(path.join(root, 'in'))}), can(${JSON.stringify(path.join(tmp, 'in'))}), can(${JSON.stringify(path.join(elsewhere, 'out'))})];
            const s = net.connect({ host: '1.1.1.1', port: 443, timeout: 3000 });
            const end = said => { console.log(JSON.stringify([...out, said])); process.exit(0); };
            s.on('connect', () => end('connected')).on('error', e => end(e.code)).on('timeout', () => end('timeout'));`;
        const command = confined({ bin: process.execPath, args: ['-e', script] }, { root, cwd: root, tmp });
        const run = spawnSync(command.bin, command.args, { cwd: root, encoding: 'utf8', timeout: 30_000 });
        server.close();
        const [inRoot, inTmp, outside, network] = JSON.parse(run.stdout || `["${run.stderr.replace(/\W/g, ' ')}"]`);
        expect([inRoot, inTmp]).toEqual([true, true]);
        expect(outside).toMatch(KEPT_FROM);
        expect(network).toMatch(KEPT_FROM);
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
    });
});
