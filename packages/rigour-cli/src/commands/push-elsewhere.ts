/**
 * The push gate for a repository of another profile than the one this run applied (an agent in one checkout pushing
 * another, `git -C <dir> push`): the gate runs again in a process of its own started in that repository, which applies
 * that repository's profile (bin.ts; utils/profile.ts takes back this run's), and its answer is the answer. Refused,
 * saying why, only when that cannot be done.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import { fileURLToPath } from 'url';

/** Set on the gate's own run, so a run that still finds another profile refuses instead of starting another. */
const RERUN = 'RIGOUR_PUSH_GATE_RERUN';

export interface ElsewhereResult { exitCode: 0 | 2; message: string }

/** The agent push hook's payload, sent on to `rigour hooks push` in `repo` as a push from there. */
export function gateInOwnProfile(repo: string, payload: Record<string, unknown>, conflict: string): ElsewhereResult {
    const refused = (why: string): ElsewhereResult => ({ exitCode: 2, message: `Rigour's push gate did not run: ${why}. ${conflict}` });
    const bin = fileURLToPath(new URL('../bin.js', import.meta.url));
    if (process.env[RERUN]) return refused('its run in that repository still found another profile');
    if (!fs.existsSync(bin)) return refused(`${bin} is missing`);
    const input = JSON.stringify({ ...payload, cwd: repo, tool_input: { command: 'git push' } });
    const run = spawnSync(process.execPath, [bin, 'hooks', 'push'], { cwd: repo, input, encoding: 'utf8', env: { ...process.env, [RERUN]: '1' } });
    if (run.status === null) return refused(`its run in that repository did not finish (${run.error?.message ?? run.signal})`);
    if (run.status !== 0) return { exitCode: 2, message: run.stderr.trim() || `the push gate in ${repo} refused the push` };
    return { exitCode: 0, message: contextOf(run.stdout) };
}

/** The note a passing gate gave the agent (PreToolUse context), if any. */
function contextOf(stdout: string): string {
    try {
        return String(JSON.parse(stdout.trim() || '{}')?.hookSpecificOutput?.additionalContext ?? '');
    } catch {
        return '';
    }
}
