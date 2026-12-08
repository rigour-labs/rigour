import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { describe, expect, it, vi } from 'vitest';

// The test run's own temporary folder (scripts/test/vitest-temp-root.mjs): whatever a test, or the code and tools it
// runs, puts in the system temp folder lands inside it, and the run removes it at the end, even after a failure.
describe('the temporary folders of a test run', () => {
    it('all live inside one folder the run made for itself', () => {
        const root = os.tmpdir();
        expect(path.basename(root)).toMatch(/^rigour-test-run-/);
        for (const home of [process.env.RIGOUR_HOME!, process.env.RIGOUR_AGENT_HOME!]) {
            expect(path.relative(fs.realpathSync(root), fs.realpathSync(home)).startsWith('..')).toBe(false);
        }
    });
});

describe('removing a test folder', () => {
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('warns, naming the folder and the error, and never throws when the folder cannot go', async () => {
        // A file URL, not a literal: the helper is plain JavaScript outside this package's sources.
        const helper = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'test', 'vitest-temp-root.mjs')).href;
        const { removeQuietly } = await import(helper) as { removeQuietly: (folder: string) => void };
        const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'remove-quietly-'));
        const held = path.join(parent, 'held');
        fs.mkdirSync(held);
        fs.writeFileSync(path.join(held, 'file'), 'x');
        fs.chmodSync(parent, 0o500); // the folder cannot be unlinked from a read-only parent, as a held file on Windows
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            expect(() => removeQuietly(held)).not.toThrow();
            expect(warn).toHaveBeenCalledTimes(1);
            expect(String(warn.mock.calls[0][0])).toContain(held);
            expect(String(warn.mock.calls[0][0])).toMatch(/EACCES|EPERM/);
            expect(fs.existsSync(held)).toBe(true);
        } finally {
            warn.mockRestore();
            fs.chmodSync(parent, 0o700);
            fs.rmSync(parent, { recursive: true, force: true });
        }
    });
});
