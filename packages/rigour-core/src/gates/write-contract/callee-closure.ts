/**
 * What a file reached by following can pass rows on to, from the import graph alone (no parsing): the files it calls
 * into, and theirs. Two imports deep they are judged (the flow follows calls that far, through helpers and barrels);
 * deeper, a file that may hold a write is a write not judged. Past the hop bound, whether rows can reach a write at
 * all is the whole closure: every importer, to the end, and everything each of them calls into.
 */
import type { Sources } from './sources.js';

/** Imports deep from a reached file whose writes are judged. */
const CALLEE_DEPTH = 2;
/** Files walked between looks at the clock. */
const CLOCK_EVERY = 256;

/** The file and what it calls into, two imports deep; and whether a write may lie deeper. */
export function reachedFrom(file: string, sources: Sources): { near: string[]; deeper: boolean } {
    const seen = new Set([file]);
    const near = [file];
    let frontier = [file];
    for (let depth = 1; depth <= CALLEE_DEPTH && frontier.length > 0; depth++) {
        frontier = unseen(frontier.flatMap(f => sources.calleesOf(f)), seen);
        near.push(...frontier);
    }
    return { near, deeper: calleesHoldWrite(frontier, seen, sources) };
}

/**
 * Whether rows passed on by these importers can reach a write: any of them or their importers (to the end), or
 * anything any of those calls into, may hold a write. Out of time, a limit is thrown (and counted by the caller).
 */
export function mayWrite(start: string[], sources: Sources): boolean {
    const up = new Set(start);
    const down = new Set<string>();
    const queue = [...start];
    for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
        if (sources.holdsWrite(file) || calleesHoldWrite([file], down, sources)) return true;
        for (const importer of unseen(sources.importersOf(file), up)) queue.push(importer);
    }
    return false;
}

/** Whether anything these files call into, to the end, may hold a write (`seen`: already walked, shared across calls). */
function calleesHoldWrite(files: string[], seen: Set<string>, sources: Sources): boolean {
    const queue = unseen(files.flatMap(f => sources.calleesOf(f)), seen);
    for (let file = queue.pop(), walked = 0; file !== undefined; file = queue.pop(), walked++) {
        if (walked % CLOCK_EVERY === 0) sources.checkTime();
        if (sources.holdsWrite(file)) return true;
        queue.push(...unseen(sources.calleesOf(file), seen));
    }
    return false;
}

/** The files not yet in `seen`, each added to it. */
function unseen(files: string[], seen: Set<string>): string[] {
    const fresh = [...new Set(files)].filter(f => !seen.has(f));
    for (const f of fresh) seen.add(f);
    return fresh;
}
