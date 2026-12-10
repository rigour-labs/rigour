import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import { ConfigSchema, type Failure } from '../types/index.js';
import { Logger, LogLevel } from '../utils/logger.js';
import { baseFindings, splitIntroduced } from './baseline.js';

const finding = (file: string, title: string, details = 'd'): Failure => ({ id: 'AST_COMPLEXITY', title, details, files: [file] } as Failure);

describe('splitIntroduced', () => {
    it("drops what the base already had, even when the change moved its numbers", () => {
        const base = { failures: [finding('a.ts', "Function 'f' has complexity of 105 (max: 10)", 'L12: x')], added: new Set<string>() };
        const head = [finding('a.ts', "Function 'f' has complexity of 109 (max: 10)", 'L19: x'), finding('a.ts', "Function 'g' has complexity of 11 (max: 10)")];
        const split = splitIntroduced(head, base);
        expect(split.preexisting.map(f => f.title)).toEqual(["Function 'f' has complexity of 109 (max: 10)"]);
        expect(split.introduced.map(f => f.title)).toEqual(["Function 'g' has complexity of 11 (max: 10)"]);
    });

    it('matches each base finding once, so a second copy of an old problem is new', () => {
        const old = finding('a.ts', 'Unhandled promise', 'L3: then');
        const split = splitIntroduced([old, finding('a.ts', 'Unhandled promise', 'L9: then')], { failures: [old], added: new Set() });
        expect(split.preexisting).toHaveLength(1);
        expect(split.introduced).toHaveLength(1);
    });

    it('never treats a finding in a file the change adds as old', () => {
        const f = finding('new.ts', 'Naming drift');
        expect(splitIntroduced([f], { failures: [f], added: new Set(['new.ts']) }).introduced).toEqual([f]);
    });
});

describe('the base comparison run', () => {
    it('runs quietly, so its "Scanning" lines never read as every check running twice, and restores the level', async () => {
        const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'baseline-quiet-'));
        const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
        const printed: string[] = [];
        const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void printed.push(args.join(' ')));
        Logger.setLevel(LogLevel.INFO);
        try {
            git('init', '-q'); git('config', 'user.email', 't@example.com'); git('config', 'user.name', 't');
            fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1;\n');
            git('add', '-A'); git('commit', '-qm', 'base');
            const pass = baseFindings(repo, ConfigSchema.parse({ version: 1 }), git('rev-parse', 'HEAD'), ['a.ts']);
            // Another review running beside it (the MCP server) keeps its own level while the pass is quiet.
            await new Promise(resolve => setTimeout(resolve, 5));
            Logger.info('beside the base pass');
            await pass;
            Logger.info('after the base pass');
            expect(printed.filter(line => line.includes('Scanning'))).toEqual([]);
            expect(printed.filter(line => /beside|after/.test(line))).toEqual([expect.stringContaining('beside the base pass'), expect.stringContaining('after the base pass')]);
        } finally {
            spy.mockRestore();
            fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    }, 60_000);
});
