import { describe, expect, it } from 'vitest';
import { workerOutcome } from './worker-outcome.js';

const limits = { heapMb: 16, timeoutMs: 60_000 };
const finished = (over: Partial<Parameters<typeof workerOutcome>[0]>) => ({ status: 0, signal: null, stdout: '', stderr: '', error: undefined, ...over });
const failure = (code: string) => Object.assign(new Error(code), { code });
const OOM = 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory';

describe('what a finished typed-checks worker means for the review', () => {
    it('is not judged past the memory or the time limit on a person\'s machine', () => {
        expect(workerOutcome(finished({ status: 134, stderr: OOM }), limits, false)).toEqual({ failures: [], hints: [], notJudged: "the typed checks needed more than their 16 MB memory limit to build this project's TypeScript program: not judged" });
        expect(workerOutcome(finished({ status: null, signal: 'SIGABRT' }), limits, false).notJudged).toContain('16 MB memory limit');
        expect(workerOutcome(finished({ status: null, signal: 'SIGTERM', error: failure('ETIMEDOUT') }), limits, false)).toEqual({ failures: [], hints: [], notJudged: 'the typed checks took longer than their 60 s limit on this project: not judged' });
    });

    it('could not run past either limit in an independent or CI review, which enforces: a gate error, never a pass', () => {
        expect(workerOutcome(finished({ status: 134, stderr: OOM }), limits, true)).toEqual({ failures: [], hints: [], notRun: "the typed checks needed more than their 16 MB memory limit to build this project's TypeScript program, so they could not run" });
        expect(workerOutcome(finished({ status: null, signal: 'SIGTERM' }), { ...limits, timeoutMs: 500 }, true)).toEqual({ failures: [], hints: [], notRun: 'the typed checks took longer than their 500 ms limit on this project, so they could not run' });
    });

    it("takes a SIGKILL, the out-of-memory killer's signal in a container, as over the memory there is: not judged locally, could not run in CI", () => {
        const killed = finished({ status: null, signal: 'SIGKILL' });
        expect(workerOutcome(killed, limits, false)).toEqual({ failures: [], hints: [], notJudged: 'the typed checks were killed by the system (SIGKILL), as when the machine or its container runs out of memory: not judged' });
        expect(workerOutcome(killed, limits, true)).toEqual({ failures: [], hints: [], notRun: 'the typed checks were killed by the system (SIGKILL), as when the machine or its container runs out of memory, so they could not run' });
    });

    it('says too much output, not a timeout, and gives any other stop or an unreadable result as an error', () => {
        expect(workerOutcome(finished({ status: null, signal: 'SIGTERM', error: failure('ENOBUFS') }), limits, false)).toEqual({ failures: [], hints: [], error: 'the typed checks gave more output than a review reads (64 MB)' });
        expect(workerOutcome(finished({ status: 1, stderr: 'TypeError: x is not a function' }), limits, false).error).toBe('the typed checks stopped (exit 1): TypeError: x is not a function');
        expect(workerOutcome(finished({ stdout: 'not json' }), limits, false).error).toBe('the typed checks gave no readable result');
        expect(workerOutcome(finished({ stdout: '{"failures":[],"hints":["h"]}' }), limits, true)).toEqual({ failures: [], hints: ['h'] });
    });
});
