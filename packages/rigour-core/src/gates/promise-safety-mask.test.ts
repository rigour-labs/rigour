import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Masking strings on every line of every Python file made the unsafe-fetch check four times slower: only a line the call pattern matches is masked. */
const masked = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock('../utils/code-mask.js', async importOriginal => {
    const actual = await importOriginal<typeof import('../utils/code-mask.js')>();
    return { ...actual, codeColumns: (line: string, ext: string) => { if (ext === 'py') masked.lines.push(line); return actual.codeColumns(line, ext); } };
});
const { PromiseSafetyGate } = await import('./promise-safety.js');

let cwd: string;
beforeEach(() => { cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'promise-safety-mask-')); masked.lines = []; });
afterEach(() => { fs.rmSync(cwd, { recursive: true, force: true }); });

describe('the Python unsafe-fetch check', () => {
    it('masks only the lines with an HTTP call on them', async () => {
        const code = ['import requests', '', 'def fetch(url):', '    note = "plain line"', '    response = requests.get(url)', '    return response.json()'].join('\n');
        fs.writeFileSync(path.join(cwd, 'fetch.py'), code);
        const found = await new PromiseSafetyGate({ check_unsafe_parse: false, check_async_without_await: false } as any).run({ cwd });
        expect(found.map(f => f.details).join('\n')).toContain('unsafe-fetch');
        expect(masked.lines).toEqual(['    response = requests.get(url)']);
    });
});
