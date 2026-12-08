/**
 * The push gate for a repository of another profile than the one this run applied (an agent in one checkout pushing
 * another, `git -C <dir> push`): the gate runs again in a process of its own started in that repository, which applies
 * that repository's profile (bin.ts; utils/profile.ts takes back this run's), and its answer is the answer. Refused,
 * saying why, when that cannot be done or does not finish in time (RIGOUR_PUSH_GATE_TIMEOUT_MS, below the agent's own
 * hook timeout); the run and everything it started are stopped then, and when this process is stopped.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import { fileURLToPath } from 'url';

/** Set on the gate's own run, so a run that still finds another profile refuses instead of starting another. */
const RERUN = 'RIGOUR_PUSH_GATE_RERUN';
/** Under Claude Code's default hook timeout (120 s), so the refusal is said before the agent gives up on the hook. */
const DEFAULT_TIMEOUT_MS = 110_000;
const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;

export interface ElsewhereResult { exitCode: 0 | 2; message: string }

/** The agent push hook's payload, sent on to `rigour hooks push` in `repo` as a push from there. */
export async function gateInOwnProfile(repo: string, payload: Record<string, unknown>, conflict: string, timeoutMs = gateTimeout()): Promise<ElsewhereResult> {
    const refused = (why: string): ElsewhereResult => ({ exitCode: 2, message: `Rigour's push gate did not run: ${why}. ${conflict}` });
    const bin = fileURLToPath(new URL('../bin.js', import.meta.url));
    if (process.env[RERUN]) return refused('its run in that repository still found another profile');
    if (!fs.existsSync(bin)) return refused(`${bin} is missing`);
    const input = JSON.stringify({ ...payload, cwd: repo, tool_input: { command: 'git push' } });
    const run = await runGate(bin, repo, input, timeoutMs);
    if (run.timedOut) return refused(`its run in ${repo} took longer than ${Math.round(timeoutMs / 1000)} s and was stopped`);
    if (run.code === null) return refused(`its run in ${repo} did not finish (${run.error ?? run.signal})`);
    if (run.code !== 0) return { exitCode: 2, message: reasons(run.stderr) || `the push gate in ${repo} refused the push` };
    return { exitCode: 0, message: contextOf(run.stdout) };
}

interface GateRun { code: number | null; signal?: string; error?: string; timedOut: boolean; stdout: string; stderr: string }

/** `rigour hooks push` in `repo`, in a process group of its own: stopped whole on timeout or when this process is. */
function runGate(bin: string, repo: string, input: string, timeoutMs: number): Promise<GateRun> {
    return new Promise(done => {
        const child = spawn(process.execPath, [bin, 'hooks', 'push'], { cwd: repo, env: { ...process.env, [RERUN]: '1' }, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
        const out = { stdout: '', stderr: '', timedOut: false };
        child.stdout.on('data', chunk => { out.stdout += chunk; });
        child.stderr.on('data', chunk => { out.stderr += chunk; });
        const stop = () => {
            try {
                if (process.platform === 'win32' || !child.pid) child.kill('SIGKILL');
                else process.kill(-child.pid, 'SIGKILL');
            } catch {
                // already gone
            }
        };
        const onSignal = (signal: NodeJS.Signals) => {
            stop();
            cleanup();
            process.kill(process.pid, signal);
        };
        const timer = setTimeout(() => { out.timedOut = true; stop(); }, timeoutMs);
        const cleanup = () => {
            clearTimeout(timer);
            for (const signal of SIGNALS) process.off(signal, onSignal);
        };
        for (const signal of SIGNALS) process.once(signal, onSignal);
        child.on('error', error => { cleanup(); done({ ...out, code: null, error: error.message }); });
        child.on('close', (code, signal) => { cleanup(); done({ ...out, code, ...(signal ? { signal } : {}) }); });
        child.stdin.end(input);
    });
}

function gateTimeout(): number {
    const set = Number(process.env.RIGOUR_PUSH_GATE_TIMEOUT_MS);
    return Number.isFinite(set) && set > 0 ? set : DEFAULT_TIMEOUT_MS;
}

/** The gate's refusal, without its progress lines (`info: …`): the reasons only. */
function reasons(stderr: string): string {
    return stderr.split('\n').filter(line => !/^\s*info:/i.test(line)).join('\n').trim();
}

/** The note a passing gate gave the agent (PreToolUse context), if any. */
function contextOf(stdout: string): string {
    try {
        return String(JSON.parse(stdout.trim() || '{}')?.hookSpecificOutput?.additionalContext ?? '');
    } catch {
        return '';
    }
}
