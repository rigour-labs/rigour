/**
 * The typed checks under a memory and time limit. They build a TypeScript program, which on a large repository can
 * outgrow any heap; in the review's own process that ended the review (out of memory, whatever the change). Here they
 * run in a child process with its own heap limit and a deadline: past either, the child is stopped and the checks are
 * not judged (a SKIP, never a pass), and the review carries on with every other check.
 */
import { fork } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import type { Config } from '../../types/index.js';
import type { TypedReply, TypedRequest } from './child.js';
import type { LoadOptions } from './program.js';
import { typedChecksApply, type Redundancy } from './redundancy.js';

export interface TypedLimits { memoryMb: number; timeoutMs: number }

/** Room for the program of a change and the files that name what it declares; a review that needs more is told so. */
export const TYPED_LIMITS: TypedLimits = { memoryMb: 3072, timeoutMs: 120_000 };

const OUT_OF_MEMORY = /heap out of memory|Reached heap limit|Allocation failed/i;
const OVERLAP = 200;

/** typedChecks (redundancy.ts) in a child process bounded by `limits`; nothing is started when the checks have nothing to do. */
export async function boundedTypedChecks(cwd: string, changedLines: Record<string, Set<number>>, config: Config, options: LoadOptions, limits: TypedLimits = TYPED_LIMITS): Promise<Redundancy> {
    if (!typedChecksApply(cwd, changedLines, config)) return { failures: [], hints: [] };
    const { entry, loader } = childEntry();
    const child = fork(entry, [], {
        execArgv: [...loader, `--max-old-space-size=${limits.memoryMb}`],
        serialization: 'advanced',
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    // V8's out-of-memory line comes before a long native stack: watched as it streams, with a little of the last chunk
    // kept so a line split across two chunks is still seen.
    let tail = '';
    let outOfMemory = false;
    child.stderr?.on('data', chunk => {
        const text = tail + String(chunk);
        if (OUT_OF_MEMORY.test(text)) outOfMemory = true;
        tail = text.slice(-OVERLAP);
    });
    let reply: TypedReply | undefined;
    child.once('message', message => { reply = message as TypedReply; });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, limits.timeoutMs);
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>(resolve => {
        child.once('error', error => resolve({ code: null, signal: null, error }));
        child.once('close', (code, signal) => resolve({ code, signal }));
        child.send({ cwd, changedLines, config, options } satisfies TypedRequest);
    });
    clearTimeout(timer);
    if (reply && 'result' in reply) return reply.result;
    if (reply && 'crash' in reply) return { failures: [], hints: [], error: `the typed checks crashed: ${reply.crash}` };
    return { failures: [], hints: [], notJudged: stopped(limits, timedOut, outOfMemory, exit) };
}

/** Why the child gave no result, in the words a report shows. */
function stopped(limits: TypedLimits, timedOut: boolean, outOfMemory: boolean, exit: { code: number | null; signal: NodeJS.Signals | null; error?: Error }): string {
    if (timedOut) return `the typed checks took longer than ${Math.round(limits.timeoutMs / 1000)} s, their limit, and were stopped: not judged`;
    if (outOfMemory) return `the typed checks needed more than ${limits.memoryMb} MB, their limit, and were stopped: not judged`;
    const how = exit.error ? exit.error.message : exit.signal ? `signal ${exit.signal}` : `exit code ${exit.code}`;
    return `the typed checks stopped before finishing (${how}): not judged`;
}

/** The child's script: the built child.js beside this file, or, run from the TypeScript sources (the tests), child.ts through tsx. */
function childEntry(): { entry: string; loader: string[] } {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const built = path.join(here, 'child.js');
    if (fs.existsSync(built)) return { entry: built, loader: [] };
    const tsx = createRequire(import.meta.url).resolve('tsx');
    return { entry: path.join(here, 'child.ts'), loader: ['--import', pathToFileURL(tsx).href] };
}
