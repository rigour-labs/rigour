/**
 * How a function's time grows with its input, measured so a busy runner's noise cannot decide the result: the base
 * input is grown until one run takes at least `minMs`, each size is timed as the fastest of a few runs, and four
 * times the base input is compared with it. Linear work gives a ratio near 4 and quadratic work near 16, so a bound
 * around 10 tells them apart with room for noise.
 */
export interface Growth { n: number; baseMs: number; largeMs: number; ratio: number }

/** The fastest of `runs` timings of `run(input)`, in ms; the input is built before the clock starts. */
function fastest<T>(input: T, run: (input: T) => void, runs = 3): number {
    let best = Infinity;
    for (let i = 0; i < runs; i++) {
        const started = performance.now();
        run(input);
        best = Math.min(best, performance.now() - started);
    }
    return best;
}

/** The growth of `run` over inputs `make(n)`, starting at `start` and doubling until the base takes `minMs`. */
export function growth<T>(make: (n: number) => T, run: (input: T) => void, start: number, minMs = 5): Growth {
    let n = start;
    let baseMs = fastest(make(n), run);
    for (let doublings = 0; baseMs < minMs && doublings < 16; doublings++) {
        n *= 2;
        baseMs = fastest(make(n), run);
    }
    const largeMs = fastest(make(n * 4), run);
    return { n, baseMs, largeMs, ratio: largeMs / baseMs };
}
