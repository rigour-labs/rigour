import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEMP_VARIABLES = ['TMPDIR', 'TMP', 'TEMP'];

/**
 * Vitest's global setup for every package: one folder of this run's own holds every temporary folder the run makes.
 * The system temp variables point into it before any test process starts, so the tests, the code they run and the
 * tools that code starts (git, the CLI, an agent's binary) all make their folders there. The teardown removes that one
 * folder and nothing else: what another process put in the system temp folder is never touched.
 */
export default function setup() {
    const saved = Object.fromEntries(TEMP_VARIABLES.map(name => [name, process.env[name]]));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-test-run-'));
    for (const name of TEMP_VARIABLES) process.env[name] = root;
    return () => {
        for (const name of TEMP_VARIABLES) {
            if (saved[name] === undefined) delete process.env[name];
            else process.env[name] = saved[name];
        }
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    };
}
