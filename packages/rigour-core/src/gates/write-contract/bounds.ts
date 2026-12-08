/**
 * How far the write contract follows rows, by where it runs. The edit hook has 300 ms per edit, so it stays close to
 * the edit; `rigour check` and a review have no such budget and judge what a pull request reaches, so they follow much
 * further. Measured with `rigour check`'s bounds: this repository's 55 changed source files (a migration added so the
 * follow runs) in 2.4 s warm / 4.9 s cold, against 0.5 / 1.2 s with the hook's; a 15,000-module chain in under 1 s
 * either way (the walk past the bound is graph lookups). Past a bound, a write is never silently left out: it is a
 * write not judged, saying the bound that was reached.
 */
export interface Bounds {
    /** Imports followed from a changed file to its importers. */
    hops: number;
    /** Files with writes judged for one run's change. */
    files: number;
    /** Imports deep from a reached file into what it calls, whose writes are judged. */
    calleeDepth: number;
    /**
     * Per write: files the flow may read, calls deep it may follow a parameter, and steps it may take (the same in both:
     * each step can recurse, and more of them overflows the stack on a recursive builder before the bound is reached).
     */
    flowFiles: number;
    flowHops: number;
    flowSteps: number;
    /** What to suggest past a bound (the hook points at `rigour check`, which follows further). */
    hint: string;
}

export const EDIT_BOUNDS: Bounds = { hops: 2, files: 20, calleeDepth: 2, flowFiles: 12, flowHops: 2, flowSteps: 400, hint: '; run `rigour check`' };
export const CHECK_BOUNDS: Bounds = { hops: 6, files: 200, calleeDepth: 6, flowFiles: 40, flowHops: 4, flowSteps: 400, hint: '' };

/** `rows from this file may reach writes beyond 2 imports or 20 files; run \`rigour check\``. */
export function beyond(bounds: Bounds): string {
    return `rows from this file may reach writes beyond ${bounds.hops} imports or ${bounds.files} files${bounds.hint}`;
}
