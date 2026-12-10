/**
 * What a finished typed-checks worker (bounded.ts) means for the review: its result, or why there is none. Past the
 * memory or the time limit, a person's own review goes on with the typed checks not judged; an independent or CI
 * review, which enforces, reports that they could not run. Any other stop is an error, never a pass.
 */
import type { SpawnSyncReturns } from 'child_process';
import type { Redundancy } from './redundancy.js';

export interface WorkerLimits { heapMb: number; timeoutMs: number }

type Finished = Pick<SpawnSyncReturns<string>, 'status' | 'signal' | 'stdout' | 'stderr' | 'error'>;

export function workerOutcome(child: Finished, limits: WorkerLimits, untrusted: boolean): Redundancy {
    const code = (child.error as NodeJS.ErrnoException | undefined)?.code;
    // Said as what it is: not judged where the review goes on without them, could not run where that is a gate error.
    const overLimit = (why: string): Redundancy => (untrusted ? { failures: [], hints: [], notRun: `${why}, so they could not run` } : { failures: [], hints: [], notJudged: `${why}: not judged` });
    if (code === 'ENOBUFS') return { failures: [], hints: [], error: 'the typed checks gave more output than a review reads (64 MB)' };
    if (code === 'ETIMEDOUT' || (child.signal === 'SIGTERM' && child.status === null)) {
        return overLimit(`the typed checks took longer than their ${readable(limits.timeoutMs)} limit on this project`);
    }
    // The time limit ends the worker with SIGTERM; a SIGKILL comes from outside, as the system's or a container's
    // out-of-memory killer sends it: over the memory there is, like the heap limit.
    if (child.signal === 'SIGKILL') return overLimit('the typed checks were killed by the system (SIGKILL), as when the machine or its container runs out of memory');
    if (child.status !== 0) {
        if (/heap out of memory|Reached heap limit|Allocation failed/i.test(child.stderr ?? '') || child.signal === 'SIGABRT' || child.status === 134) {
            return overLimit(`the typed checks needed more than their ${limits.heapMb} MB memory limit to build this project's TypeScript program`);
        }
        return { failures: [], hints: [], error: `the typed checks stopped (exit ${child.status ?? child.signal}): ${(child.stderr ?? '').trim().split('\n').slice(-3).join(' ').slice(0, 300)}` };
    }
    try {
        return JSON.parse(child.stdout) as Redundancy;
    } catch {
        return { failures: [], hints: [], error: 'the typed checks gave no readable result' };
    }
}

/** A limit as people read it: whole seconds, or milliseconds under one second. */
function readable(ms: number): string {
    return ms < 1000 ? `${ms} ms` : `${Math.round(ms / 1000)} s`;
}
