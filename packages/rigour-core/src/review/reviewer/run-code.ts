/**
 * review.reviewer.run_code: a judge may write and run scratch code to confirm a problem. Off by default. When on, a judge
 * whose sandbox was verified (judge-sandbox.ts) runs in a throwaway copy of the reviewed commit (throwaway-copy.ts),
 * sandboxed, with no network, no secret-looking variable and no git credential helper, in a process group of its own
 * that is ended afterwards, and its working copy is never evidence: quotes are still checked against the person's
 * checkout. Refused, and said, where the change's code must not run on the reviewer's say-so: CI, an independent
 * review, a backtest replay. Running code costs more tokens and time; the caps apply as to any run.
 */
import path from 'path';
import { ADAPTERS, type ReviewerName } from './adapters.js';
import { CI_MARKERS } from '../../telemetry/telemetry.js';
import type { Exec } from './exec.js';
import { GIT_WITHOUT_CREDENTIALS, secretVariables } from './judge-env.js';
import { withRunCode } from './prompt.js';
import { codexHomeOf } from './cli-leftovers.js';
import { codexModel } from './codex-model.js';
import type { CopyPool } from './copy-pool.js';
import { judgeTmpDir } from './throwaway-copy.js';

export interface RunCodeContext { ci: boolean; independent: boolean; backtest: boolean }

/** Whether this run is CI: the --ci flag, or a variable a CI service sets (telemetry's list: Jenkins, Azure, TeamCity…). */
export function isCi(flag: boolean | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
    const set = (value: string | undefined) => !!value && !/^(0|false|no)$/i.test(value.trim());
    return !!flag || CI_MARKERS.some(name => set(env[name]));
}

/** Why this run may not run the change's code (CI, an independent review, a backtest), or undefined when it may. */
export function codeRunRefusal(context: RunCodeContext): string | undefined {
    return context.ci ? 'this is CI (a CI variable such as CI or GITHUB_ACTIONS, or --ci)'
        : context.independent ? 'an independent review runs none of the change\'s code'
            : context.backtest ? 'a backtest replays reviews read-only' : undefined;
}

/** Whether any judge may run code on this run, and the line that says why not when the team turned it on. */
export function runCodeAllowed(setting: 'off' | 'on', context: RunCodeContext, size: () => string | undefined = () => undefined): { on: boolean; refused?: string } {
    if (setting !== 'on') return { on: false };
    const why = codeRunRefusal(context);
    if (why) return { on: false, refused: `run_code refused: ${why}; every judge stays read-only` };
    // Last, and only when everything else allows it: the base must turn it on, and the copies must fit (copy-size.ts).
    const tooBig = size();
    return tooBig ? { on: false, refused: tooBig } : { on: true };
}

/** Why `name` stays read-only although run_code is on, or undefined when it runs code. */
export function judgeRunCodeRefusal(name: ReviewerName, version: string | undefined, env?: Record<string, string>): string | undefined {
    const why = ADAPTERS[name].runCodeRefusal(version) ?? (name === 'codex' ? codexModel(codexHomeOf(env)).refused : undefined);
    return why ? `run_code: ${why}; ${name} stays read-only` : undefined;
}

/** How a judge that ran code is named in the output and the record. */
export function ranCodeLabel(name: string): string {
    return name === 'claude' ? `${name} (ran code in a sandboxed throwaway copy)` : `${name} (ran code in a throwaway copy)`;
}

export interface CodeRun { binary: string; name: ReviewerName; version: string; prompt: string; model: string | undefined; reasoning?: 'low' | 'medium' | 'high'; timeoutMs: number; unset: string[]; env?: Record<string, string>; work?: string }

/** The variables a judge that runs code runs without: what run-code removes on top of the judge's own unset list. */
export function runCodeUnset(name: ReviewerName, unset: string[], keep: string[] = []): string[] {
    return [...new Set([...unset, ...secretVariables(name)])].filter(variable => !keep.includes(variable));
}

/** The model a codex judge that runs code uses: Rigour's choice, else the person's own (codex-model.ts). */
export function runCodeModel(run: Pick<CodeRun, 'name' | 'model' | 'env'>): string | undefined {
    return run.model ?? (run.name === 'codex' ? codexModel(codexHomeOf(run.env)).model : undefined);
}

/**
 * One judge run that may run code: in a copy from the review's pool (copy-pool.ts), told so in its prompt, without
 * secret-looking variables (its own login kept: for codex, its provider's key variable) or git credentials or the
 * person's global git config, in a process group of its own, ended afterwards. A copy that cannot be had is a failed
 * run, said as one.
 */
export async function runInCopy(pool: CopyPool, repo: string, exec: Exec, run: CodeRun): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const codex = run.name === 'codex' ? codexModel(codexHomeOf(run.env)) : undefined;
    const result = await pool.run((dir, started, tmp) => exec(run.binary, ADAPTERS[run.name].args(withRunCode(run.prompt, dir), run.model, {
        reasoning: run.reasoning, version: run.version, runCode: true, place: { copy: dir, repo, tmp, ...(run.work ? { work: run.work } : {}) }, ...(codex ? { codexConfig: codex.overrides } : {}),
    }), {
        cwd: dir, timeoutMs: run.timeoutMs, unset: runCodeUnset(run.name, run.unset, codex?.keyVariable ? [codex.keyVariable] : []),
        env: { ...run.env, ...GIT_WITHOUT_CREDENTIALS, ...judgeTmpEnv(tmp) }, detached: true, onSpawn: started,
    }), run.env);
    return 'error' in result ? { exitCode: 1, stdout: '', stderr: result.error } : result;
}

/**
 * The judge's own temporary directory (throwaway-copy.ts), removed with its copy: every tool's TMPDIR (a fixed-name
 * folder such as pytest's would collide with another session's in a shared one), Claude Code's base for it, and Go's
 * build cache, temporary files and telemetry.
 */
function judgeTmpEnv(tmp: string): Record<string, string> {
    const dir = judgeTmpDir(tmp);
    return {
        CLAUDE_CODE_TMPDIR: tmp, TMPDIR: dir, TMP: dir, TEMP: dir,
        GOCACHE: path.join(dir, 'go-build'), GOTMPDIR: dir, GOTELEMETRY: 'off', GOTELEMETRYDIR: path.join(dir, 'go-telemetry'),
    };
}
