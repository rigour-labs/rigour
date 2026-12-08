import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The embedding library is imported into Rigour, so it never resolves from the project being worked on: its
 * node_modules is the change's code. Rigour itself is made to lack the library here (in this repository it has one),
 * so only the project and Rigour's home are left to find it in.
 */
vi.mock('module', async importOriginal => {
    const actual = await importOriginal<typeof import('module')>();
    const createRequire = (base: string | URL) => {
        if (String(base).includes('semantic-runtime')) return Object.assign(() => undefined, { resolve: () => { throw new Error('not next to Rigour'); } }) as unknown as NodeRequire;
        return actual.createRequire(base);
    };
    return { ...actual, default: { ...actual, createRequire }, createRequire };
});
const { locateTransformers, semanticRuntimeDir } = await import('./semantic-runtime.js');

let home: string;
let project: string;
const original = { home: process.env.RIGOUR_HOME, cwd: process.cwd() };
const plant = (dir: string) => {
    const pkg = path.join(dir, 'node_modules', '@huggingface', 'transformers');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@huggingface/transformers', main: 'index.js' }));
    fs.writeFileSync(path.join(pkg, 'index.js'), 'module.exports = {};');
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"fixture"}');
};

beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'semantic-home-'));
    project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'semantic-project-')));
    process.env.RIGOUR_HOME = home;
    plant(project);
    process.chdir(project);
});
afterEach(() => {
    process.chdir(original.cwd);
    process.env.RIGOUR_HOME = original.home;
    for (const dir of [home, project]) fs.rmSync(dir, { recursive: true, force: true });
});

describe('where the embedding library is loaded from', () => {
    it('never the project being worked on, only Rigour\'s own install or its home', () => {
        const legacy = locateTransformers as (cwd?: string) => string | undefined; // before 7.2.1 it took the project
        expect(legacy(project)).toBeUndefined();
        plant(semanticRuntimeDir());
        expect(legacy(project)).toBe(fs.realpathSync(path.join(semanticRuntimeDir(), 'node_modules', '@huggingface', 'transformers', 'index.js')));
    });
});
