/**
 * The typed checks worker's heap limit (bounded.ts): what a review in this process could have used before the checks
 * moved to a process of their own, never less. That is Node's own heap limit, or the `--max-old-space-size` a person
 * set in `NODE_OPTIONS` when it is larger, held to the memory the machine (or its container) has.
 */
import os from 'os';
import v8 from 'v8';

const MB = 1024 * 1024;

export interface HeapInputs { env: NodeJS.ProcessEnv; nodeLimitBytes: number; memoryBytes: number }

export function workerHeapMb({ env, nodeLimitBytes, memoryBytes }: HeapInputs = currentHeapInputs()): number {
    const asked = /--max-old-space-size[= ](\d+)/.exec(env.NODE_OPTIONS ?? '')?.[1];
    const wanted = Math.max(nodeLimitBytes / MB, asked ? Number(asked) : 0);
    return Math.max(256, Math.floor(Math.min(wanted, memoryBytes / MB)));
}

/** This process's: its environment, its heap limit, and the memory it may have (a container's limit, else the machine's). */
function currentHeapInputs(): HeapInputs {
    const constrained = (process as { constrainedMemory?: () => number | undefined }).constrainedMemory?.();
    const memoryBytes = constrained && constrained > 0 ? Math.min(constrained, os.totalmem()) : os.totalmem();
    return { env: process.env, nodeLimitBytes: v8.getHeapStatistics().heap_size_limit, memoryBytes };
}
