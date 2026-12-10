/**
 * The typed checks within a memory and a time limit. Building a TypeScript program can take more memory than a review
 * has: a large monorepo's ran a 4 GB review, then a 10 GB one, out of memory. So the checks run in a process of their
 * own with its own heap cap (typed-worker.ts). Past the cap or the time limit that process ends and the review goes on,
 * never a crash: on a person's own machine the typed checks are then not judged (SKIP, said why); in an independent or
 * CI review, which enforces, they could not run (a gate error, like a program that cannot be built), never a pass.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import type { Config } from '../../types/index.js';
import type { LoadOptions } from './program.js';
import { typedChecks, type Redundancy } from './redundancy.js';
import { workerEnv } from './worker-env.js';
import { workerOutcome, type WorkerLimits } from './worker-outcome.js';

/** What the worker is given: changed lines as arrays, since a Set does not survive JSON. */
export interface TypedJob { cwd: string; changedLines: Record<string, number[]>; config: Config; options: LoadOptions }

type TypedLimits = WorkerLimits;

/** At most 3 GB of heap, and never more than 40% of the machine's memory; three minutes. */
const TYPED_LIMITS: TypedLimits = {
    heapMb: Math.max(256, Math.min(3072, Math.floor((os.totalmem() / 1024 / 1024) * 0.4))),
    timeoutMs: 180_000,
};

/** How a run of the typed checks is bounded: its limits, and whether it enforces (an independent or CI review). */
export interface TypedRun { limits?: Partial<TypedLimits>; untrusted?: boolean }

/** The typed checks, in a process of their own under the run's limits; in this process only where no worker can start. */
export function boundedTypedChecks(cwd: string, changedLines: Record<string, Set<number>>, config: Config, options: LoadOptions, run: TypedRun = {}): Redundancy {
    const worker = workerCommand();
    if (!worker) return typedChecks(cwd, changedLines, config, options);
    const limits = { ...TYPED_LIMITS, ...run.limits };
    const job: TypedJob = { cwd, changedLines: Object.fromEntries(Object.entries(changedLines).map(([file, lines]) => [file, [...lines]])), config, options };
    const child = spawnSync(process.execPath, [`--max-old-space-size=${limits.heapMb}`, ...worker], {
        input: JSON.stringify(job), encoding: 'utf8', timeout: limits.timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: workerEnv(),
    });
    return workerOutcome(child, limits, !!run.untrusted);
}

/**
 * The worker's arguments after node's own: the built worker beside this module, or, from source, the source worker
 * through tsx (never a `dist/` that may be older than the source). Undefined when neither can start.
 */
function workerCommand(): string[] | undefined {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const built = path.join(here, 'typed-worker.js');
    if (fs.existsSync(built)) return [built];
    const source = path.join(here, 'typed-worker.ts');
    if (!fs.existsSync(source)) return undefined;
    try {
        return ['--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx/esm')).href, source];
    } catch {
        return undefined;
    }
}
