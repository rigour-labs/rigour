import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mergeCredentialFindings } from './credential-merge.js';
import { FrontendSecretExposureGate } from './frontend-secret-exposure.js';
import { SecurityPatternsGate } from './security-patterns.js';
import { GateRunner } from './runner.js';
import { ConfigSchema, type Failure } from '../types/index.js';

// Built at run time: no key-shaped literal is kept in the repository.
const GITHUB_TOKEN = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'credential-merge-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const put = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
};

async function both(): Promise<Failure[]> {
    return [...await new SecurityPatternsGate({}).run({ cwd: dir, ignore: [] } as any), ...await new FrontendSecretExposureGate({}).run({ cwd: dir } as any)];
}

describe('one credential, one finding', () => {
    it('reports a token in a CommonJS Node file once, as a hard-coded secret, never as a frontend exposure', async () => {
        put('src/tok.js', `module.exports = { token: '${GITHUB_TOKEN}' };\n`);
        const merged = mergeCredentialFindings(await both());
        expect(merged.map(f => f.title)).toEqual(['Security: HARDCODED SECRETS']);
        expect(JSON.stringify(merged)).not.toMatch(/frontend/i);
    });

    it('keeps the hard-coded secret for a key in client code, and says in its hint that the file ships to the browser', async () => {
        put('src/components/Token.tsx', `export const token = '${GITHUB_TOKEN}';\n`);
        const merged = mergeCredentialFindings(await both());
        expect(merged).toHaveLength(1);
        expect(merged[0].id).toBe('security-patterns');
        expect(merged[0].hint).toContain('This file ships to the browser, so anyone who loads the page can read the key.');
    });

    it('does it in a run too: the review and rigour check see one finding for the line', async () => {
        put('src/tok.js', `module.exports = { token: '${GITHUB_TOKEN}' };\n`);
        const report = await new GateRunner(ConfigSchema.parse({ version: 1 })).run(dir, ['src/tok.js'], undefined, { record: false });
        expect(report.failures.filter(f => f.files?.[0] === 'src/tok.js' && f.line === 1).map(f => f.id)).toEqual(['security-patterns']);
    });

    it('leaves a frontend literal alone when the security check did not report that line', () => {
        const frontend = { id: 'frontend-secret-exposure', title: 'Security: Frontend Secret Exposure — X', details: '[CWE-312] X (literal key) in [definite frontend] file — `x` at line 3', files: ['a.ts'], line: 3 };
        const elsewhere = { id: 'security-patterns', title: 'Security: HARDCODED SECRETS', details: 'k', files: ['a.ts'], line: 4 };
        expect(mergeCredentialFindings([frontend, elsewhere])).toEqual([frontend, elsewhere]);
    });
});

describe('what counts as server code to the frontend check', () => {
    it('reads a CommonJS module with no ES import or export as Node code, and an ES module as possibly bundled', async () => {
        const secretRef = 'const key = process.env.STRIPE_SECRET_KEY;\n';
        put('src/a.js', `${secretRef}module.exports = { key };\n`);
        put('src/b.js', `${secretRef}exports.key = key;\n`);
        put('src/c.js', `import x from 'y';\n${secretRef}const z = require('z');\nexport { key };\n`);
        put('src/d.js', `${secretRef}export const a = key;\n`);
        const files = (await new FrontendSecretExposureGate({}).run({ cwd: dir } as any)).map(f => f.files?.[0]).sort();
        expect(files).toEqual(['src/c.js', 'src/d.js']);
    });

    it('reports no secret-named variable in such a file, and calls a literal key there a key in source', async () => {
        put('src/server.js', `const key = process.env.STRIPE_SECRET_KEY;\nconst send = '${'SG.' + 'abcdefghijklmnopqrstuv' + '.' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefg'}';\nmodule.exports = { key, send };\n`);
        const findings = await new FrontendSecretExposureGate({}).run({ cwd: dir } as any);
        expect(findings.some(f => f.details.includes('env var ref'))).toBe(false);
        expect(findings).toHaveLength(1); // the SendGrid key, a format the security check does not know
        for (const f of findings) {
            expect(f.title).toMatch(/^Security: Secret Key in Source — /);
            expect(f.details).toContain('in a source file');
            expect(`${f.title} ${f.details} ${f.hint}`).not.toMatch(/frontend|bundle/i);
        }
    });
});
