import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HallucinatedImportsGate } from './hallucinated-imports/index.js';

// Real files, no mocks: the repository's `ignore` list says which files are not scanned, never which files exist.
let repo: string;
const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); fs.writeFileSync(path.join(repo, file), text); };
const run = (files: string[], ignore: string[]) => new HallucinatedImportsGate({ enabled: true }).run({ cwd: repo, patterns: files, ignore });
const flagged = (failures: Awaited<ReturnType<typeof run>>) => failures.map(f => [f.files?.[0], [...f.details.matchAll(/L\d+: import '([^']+)'/g)].map(m => m[1])]);
beforeEach(() => { repo = fs.mkdtempSync(path.join(os.tmpdir(), 'imports-ignored-')); });
afterEach(() => { fs.rmSync(repo, { recursive: true, force: true }); });

describe('an import of a file the repository ignores', () => {
    beforeEach(() => {
        write('package.json', '{"name":"acme-app"}');
        write('src/hooks/input-validator.ts', 'export function scan(text: string) { return text.length > 0; }\n');
        write('src/legacy/__init__.py', '');
        write('src/legacy/app.py', 'def run():\n    return 1\n');
    });

    it('resolves an ignored file that exists on disk: ignore means "not scanned", not "missing"', async () => {
        write('src/redact.ts', "import { scan } from './hooks/input-validator.js';\nexport const redact = scan;\n");
        write('src/main.py', 'from .legacy.app import run\n');
        const ignore = ['src/hooks/input-validator.ts', 'src/legacy/**'];
        expect(flagged(await run(['src/redact.ts', 'src/main.py'], ignore))).toEqual([]);
    });

    it('still blocks an import of a file that does not exist, even under an ignored folder', async () => {
        write('src/redact.ts', "import { scan } from './hooks/missing-validator.js';\nexport const redact = scan;\n");
        expect(flagged(await run(['src/redact.ts'], ['src/hooks/**']))).toEqual([['src/redact.ts', ['./hooks/missing-validator.js']]]);
    });
});
