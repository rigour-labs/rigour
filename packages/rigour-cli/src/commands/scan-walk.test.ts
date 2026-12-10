import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectStackSignals } from './scan-stack.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const tmp = (name: string) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), name)); dirs.push(dir); return dir; };

describe('the stack a scan detects', () => {
    it('never walks a linked folder: files behind a link are not the repository\'s', async () => {
        const repo = tmp('scan-walk-');
        const elsewhere = tmp('scan-walk-elsewhere-');
        fs.writeFileSync(path.join(elsewhere, 'Dockerfile'), 'FROM scratch\n');
        fs.writeFileSync(path.join(elsewhere, 'schema.sql'), 'create table t (id int);\n');
        fs.writeFileSync(path.join(repo, 'index.ts'), 'export const a = 1;\n');
        fs.symlinkSync(elsewhere, path.join(repo, 'linked'), 'junction');
        fs.symlinkSync(repo, path.join(repo, 'loop'), 'junction');
        const signals = await detectStackSignals(repo);
        expect(signals.languages).toContain('TypeScript');
        expect(signals).toMatchObject({ hasDocker: false, hasSql: false });
    });
});
