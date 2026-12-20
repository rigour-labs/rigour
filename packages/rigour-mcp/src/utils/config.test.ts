import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rigourUserDir } from '@rigour-labs/core';
import { getMemoryPath, loadConfig, resolveCwd } from './config.js';

describe('loadConfig', () => {
    let dir: string | undefined;
    afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = undefined; vi.restoreAllMocks(); });

    it('uses defaults without writing anything when the repository has no rigour.yml', async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-config-'));
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const config = await loadConfig(dir);
        expect(config.gates.max_file_lines).toBe(500);
        expect(fs.readdirSync(dir)).toEqual([]);
    });

    it('names the scoped package and the current command, never the unscoped `rigour` package someone else owns', async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-config-'));
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
        await loadConfig(dir);
        const said = logged.mock.calls.map(call => String(call[0])).join('\n');
        expect(said).toContain('npx @rigour-labs/cli setup');
        expect(said).not.toMatch(/npx rigour\b|\binit\b/);
    });

    it("reads the repository's rigour.yml when it has one", async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-config-'));
        fs.writeFileSync(path.join(dir, 'rigour.yml'), 'version: 1\ngates:\n  semantic_bugs:\n    enabled: true\n');
        expect((await loadConfig(dir)).gates.semantic_bugs?.enabled).toBe(true);
    });
});

describe('resolveCwd', () => {
    const configured = process.env.RIGOUR_CWD;
    afterEach(() => { if (configured === undefined) delete process.env.RIGOUR_CWD; else process.env.RIGOUR_CWD = configured; });

    it("prefers the call's cwd, then RIGOUR_CWD, then where the server started", () => {
        process.env.RIGOUR_CWD = '/repos/configured';
        expect(resolveCwd({ cwd: '/repos/given' })).toBe('/repos/given');
        expect(resolveCwd({})).toBe('/repos/configured');
        expect(resolveCwd({ cwd: 42 })).toBe('/repos/configured');
        delete process.env.RIGOUR_CWD;
        expect(resolveCwd(undefined)).toBe(process.cwd());
    });
});

describe('user-scope memory', () => {
    it("lives in the CLI's state directory: a RIGOUR_HOME ending in .rigour is that directory itself", async () => {
        const set = process.env.RIGOUR_HOME;
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-home-'));
        try {
            process.env.RIGOUR_HOME = path.join(home, '.rigour');
            expect(await getMemoryPath(home, 'user')).toBe(path.join(home, '.rigour', 'memory.json'));
            expect(path.dirname(await getMemoryPath(home, 'user'))).toBe(rigourUserDir());
        } finally {
            if (set === undefined) delete process.env.RIGOUR_HOME; else process.env.RIGOUR_HOME = set;
            fs.rmSync(home, { recursive: true, force: true });
        }
    });
});
