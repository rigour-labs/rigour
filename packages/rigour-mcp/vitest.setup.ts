import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll } from 'vitest';
import { removeQuietly } from '../../scripts/test/vitest-temp-root.mjs';
import { CI_MARKERS } from '../rigour-core/src/telemetry/telemetry.js';

// No CI variable from the runner: the code under test decides by them (learning never promotes on recurrence in CI,
// no judge runs code in CI), so a test means CI only when it says so, and runs the same on a laptop and in CI.
for (const name of CI_MARKERS) delete process.env[name];
// Nor an agent's: some decisions are only a person's, and a test means an agent only when it says so.
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CURSOR_AGENT', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_CI', 'CODEX_THREAD_ID', 'GEMINI_CLI', 'CLINE_ACTIVE']) delete process.env[name];

// The same isolation as core's and the CLI's: a throwaway Rigour home and agent home, no profiles, no reviewer choice
// from the shell, and never the person's real Claude Code CLI.
delete process.env.RIGOUR_REVIEWER_MODE;
delete process.env.RIGOUR_REVIEWER_PANEL;
process.env.RIGOUR_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-home-'));
process.env.RIGOUR_PROFILES = path.join(process.env.RIGOUR_HOME, 'no-profiles.json');
process.env.RIGOUR_AGENT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'rigour-agent-home-'));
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
