/**
 * A scratch folder in the temporary directory that never outlives the run: removed when the work ends, when it throws,
 * and when Rigour is interrupted first (Ctrl-C, SIGTERM, SIGHUP: review/reviewer/on-termination.ts).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { onTermination } from '../review/reviewer/on-termination.js';

export interface ScratchDir {
    dir: string;
    /** Removes the folder and everything in it; safe to call more than once. */
    remove(): void;
}

/** A new, empty folder named `<tmp>/<prefix>XXXXXX`, removed by `remove()` or on an interruption before it. */
export function scratchDir(prefix: string): ScratchDir {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    const rm = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    const unregister = onTermination(rm);
    return {
        dir,
        remove: () => {
            unregister();
            rm();
        },
    };
}

/** Runs `work` in a scratch folder and removes it afterwards, whether `work` returns or throws. */
export async function withScratchDir<T>(prefix: string, work: (dir: string) => Promise<T>): Promise<T> {
    const scratch = scratchDir(prefix);
    try {
        return await work(scratch.dir);
    } finally {
        scratch.remove();
    }
}
