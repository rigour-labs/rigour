import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, vi } from 'vitest';
import { removeQuietly } from '../../scripts/test/vitest-temp-root.mjs';
import { CI_MARKERS } from '../rigour-core/src/telemetry/telemetry.js';

// No CI variable from the runner: the code under test decides by them (learning never promotes on recurrence in CI,
// no judge runs code in CI), so a test means CI only when it says so, and runs the same on a laptop and in CI.
for (const name of CI_MARKERS) delete process.env[name];
// Nor an agent's: some decisions are only a person's, and a test means an agent only when it says so.
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CURSOR_AGENT', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_CI', 'CODEX_THREAD_ID', 'GEMINI_CLI', 'CLINE_ACTIVE']) delete process.env[name];

// Always a throwaway home, never the developer's or CI's own (a real RIGOUR_HOME would steer every test), and no
// reviewer choice from the shell: the environment layer of the reviewer settings is set by a test that means it.
delete process.env.RIGOUR_REVIEWER_MODE;
delete process.env.RIGOUR_REVIEWER_PANEL;
// State Rigour keeps outside the workspace (~/.rigour) goes to a throwaway home in tests, never the real one.
process.env.RIGOUR_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-home-'));
// And the person's own profiles (~/.rigour/profiles.json) never steer a test.
process.env.RIGOUR_PROFILES = path.join(process.env.RIGOUR_HOME, 'no-profiles.json');
// Agents' user-level configs (~/.claude, ~/.cursor, ...) go to a throwaway home too: os.homedir() ignores a
// HOME a test sets inside a worker thread, so nothing reaches the real one unless a test points here itself.
process.env.RIGOUR_AGENT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-agent-home-'));
// And no test ever runs the person's real Claude Code CLI.
process.env.RIGOUR_CLAUDE_CLI = path.join(process.env.RIGOUR_AGENT_HOME, 'no-claude-cli');
// Both homes belong to this test file alone, and go when it ends, whatever its tests did to the environment.
const homes = [process.env.RIGOUR_HOME, process.env.RIGOUR_AGENT_HOME] as string[];
afterAll(() => { for (const home of homes) removeQuietly(home); });
// git run by a test, or by the code under test, never starts its own garbage collection or maintenance: a git still
// writing pack files after a test races the test's cleanup of its temporary repository (ENOTEMPTY on .git/objects/pack).
process.env.GIT_CONFIG_COUNT = '2';
process.env.GIT_CONFIG_KEY_0 = 'gc.auto';
process.env.GIT_CONFIG_VALUE_0 = '0';
process.env.GIT_CONFIG_KEY_1 = 'maintenance.auto';
process.env.GIT_CONFIG_VALUE_1 = 'false';

// Mock Transformers.js to avoid native binary dependency issues and speed up tests
vi.mock('@xenova/transformers', () => ({
    pipeline: async () => {
        // Return a mock extractor that produces deterministic "embeddings"
        return async (text: string) => {
            // Create a fake vector based on the text length or hash
            const vector = new Array(384).fill(0);
            for (let i = 0; i < Math.min(text.length, 384); i++) {
                vector[i] = text.charCodeAt(i) / 255;
            }
            return { data: new Float32Array(vector) };
        };
    },
    env: {
        allowImageProcessors: false,
    },
}));

// Also mock sharp just in case something else pulls it in
vi.mock('sharp', () => ({
    default: () => ({
        resize: () => ({
            toFormat: () => ({
                toBuffer: async () => Buffer.from([]),
            }),
        }),
    }),
}));
