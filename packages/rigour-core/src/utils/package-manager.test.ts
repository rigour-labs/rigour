import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dependenciesMissing, installCommandOf, packageManagerOf, scriptCommand } from './package-manager.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'package-manager-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const write = (file: string, body = '') => fs.writeFileSync(path.join(dir, file), body);

describe('the package manager a project installs with', () => {
    it('is read from the lockfile', () => {
        for (const [lockfile, manager] of [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lockb', 'bun'], ['bun.lock', 'bun'], ['package-lock.json', 'npm']]) {
            const project = fs.mkdtempSync(path.join(dir, 'p-'));
            fs.writeFileSync(path.join(project, lockfile), '');
            expect(packageManagerOf(project)).toBe(manager);
        }
    });

    it("falls back to package.json's packageManager, then npm", () => {
        expect(packageManagerOf(dir)).toBe('npm');
        write('package.json', JSON.stringify({ packageManager: 'pnpm@9.1.0' }));
        expect(packageManagerOf(dir)).toBe('pnpm');
        expect(installCommandOf(dir)).toBe('pnpm install');
    });

    it("runs a script with the project's own manager", () => {
        write('pnpm-lock.yaml');
        expect(scriptCommand(dir, 'typecheck')).toEqual({ bin: process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', args: ['run', '--silent', 'typecheck'] });
        fs.rmSync(path.join(dir, 'pnpm-lock.yaml'));
        write('yarn.lock');
        expect(scriptCommand(dir, 'typecheck').args).toEqual(['run', 'typecheck']);
    });

    it('knows the dependencies are missing only when the project declares some and has no node_modules', () => {
        expect(dependenciesMissing(dir)).toBe(false); // no package.json
        write('package.json', JSON.stringify({ scripts: { test: 'node t.js' } }));
        expect(dependenciesMissing(dir)).toBe(false); // declares none
        write('package.json', JSON.stringify({ devDependencies: { typescript: '^5' } }));
        expect(dependenciesMissing(dir)).toBe(true);
        fs.mkdirSync(path.join(dir, 'node_modules'));
        expect(dependenciesMissing(dir)).toBe(false);
    });

    it("counts a Yarn Plug'n'Play install, which has no node_modules, as installed", () => {
        write('package.json', JSON.stringify({ devDependencies: { typescript: '^5' } }));
        write('yarn.lock');
        expect(dependenciesMissing(dir)).toBe(true);
        write('.pnp.cjs', 'module.exports = {};\n');
        expect(dependenciesMissing(dir)).toBe(false);
    });
});
