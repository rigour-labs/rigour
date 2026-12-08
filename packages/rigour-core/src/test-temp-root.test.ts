import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';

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
