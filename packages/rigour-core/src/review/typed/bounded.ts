/**
 * The typed checks within a memory and a time limit. Building a TypeScript program can take more memory than a review
 * has: a large monorepo's ran a 4 GB review, then a 10 GB one, out of memory. So the checks run in a process of their
 * own with its own heap cap (typed-worker.ts); past the cap or the time limit that process ends, and the review goes on
 * with the typed checks not judged, said why, never a crash and never a pass.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import type { Config } from '../../types/index.js';
import type { LoadOptions } from './program.js';
import { typedChecks, type Redundancy } from './redundancy.js';

/** What the worker is given: changed lines as arrays, since a Set does not survive JSON. */
export interface TypedJob { cwd: string; changedLines: Record<string, number[]>; config: Config; options: LoadOptions }

export interface TypedLimits { heapMb: number; timeoutMs: number }

/** At most 3 GB of heap, and never more than 40% of the machine's memory; three minutes. */
const TYPED_LIMITS: TypedLimits = {
    heapMb: Math.max(256, Math.min(3072, Math.floor((os.totalmem() / 1024 / 1024) * 0.4))),
    timeoutMs: 180_000,
};

/** The typed checks, in a process of their own under `limits`; in this process only where no built worker exists (a source checkout's tests). */
export function boundedTypedChecks(cwd: string, changedLines: Record<string, Set<number>>, config: Config, options: LoadOptions, limits: TypedLimits = TYPED_LIMITS): Redundancy {
    const worker = workerPath();
    if (!worker) return typedChecks(cwd, changedLines, config, options);
    const job: TypedJob = { cwd, changedLines: Object.fromEntries(Object.entries(changedLines).map(([file, lines]) => [file, [...lines]])), config, options };
    const run = spawnSync(process.execPath, [`--max-old-space-size=${limits.heapMb}`, worker], {
        input: JSON.stringify(job), encoding: 'utf8', timeout: limits.timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
    });
    const timedOut = (run.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' || (run.signal === 'SIGTERM' && run.status === null);
    if (timedOut) return notJudged(`the typed checks took longer than their ${Math.round(limits.timeoutMs / 1000)} s limit on this project: not judged`);
    if (run.status !== 0) {
        if (/heap out of memory|Reached heap limit|Allocation failed/i.test(run.stderr ?? '') || run.signal === 'SIGABRT' || run.status === 134) {
            return notJudged(`the typed checks needed more than their ${limits.heapMb} MB memory limit to build this project's TypeScript program: not judged`);
        }
        return { failures: [], hints: [], error: `the typed checks stopped (exit ${run.status ?? run.signal}): ${(run.stderr ?? '').trim().split('\n').slice(-3).join(' ').slice(0, 300)}` };
    }
    try {
        return JSON.parse(run.stdout) as Redundancy;
    } catch {
        return { failures: [], hints: [], error: 'the typed checks gave no readable result' };
    }
}

function notJudged(why: string): Redundancy {
    return { failures: [], hints: [], notJudged: why };
}

/** The built worker beside this module, or, from source, the package's built one; undefined when there is none. */
function workerPath(): string | undefined {
    const here = path.dirname(fileURLToPath(import.meta.url));
    for (const candidate of [path.join(here, 'typed-worker.js'), path.join(here, '..', '..', '..', 'dist', 'review', 'typed', 'typed-worker.js')]) {
        if (fs.existsSync(candidate)) return candidate;
    }
    return undefined;
}
