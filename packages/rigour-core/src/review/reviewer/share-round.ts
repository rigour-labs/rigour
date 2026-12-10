/**
 * Runs started together share the review's cost cap: each is given its share, decided before any starts. A run that
 * stops at its share has not reached the review's cap while the others still run, and what it may get again is known
 * only once they are done. So a round waits for every first attempt, then gives each run that stopped at its share an
 * equal part of what is left; none when less than a run's minimum is left.
 */
export interface ShareRound {
    /** Called once by each run when its first attempt is done; `stoppedAtShare` when its share stopped it. */
    arrive(stoppedAtShare: boolean): void;
    /** For a run that stopped at its share: what it may spend on its second attempt, once every first attempt is done. */
    retryShare(): Promise<number | undefined>;
}

/**
 * A round of `count` runs. `left` is what the review's cap leaves when every first attempt is done (undefined with no
 * cap); `minimum` is the least a run may be started with.
 */
export function shareRound(count: number, left: () => number | undefined, minimum: number): ShareRound {
    let arrived = 0;
    let stopped = 0;
    let release!: (share: number | undefined) => void;
    const done = new Promise<number | undefined>(resolve => { release = resolve; });
    const settle = () => {
        const rest = left();
        const share = rest === undefined ? undefined : rest / Math.max(1, stopped);
        release(share === undefined || share >= minimum ? share : 0);
    };
    if (count <= 0) settle();
    return {
        arrive(stoppedAtShare) {
            if (stoppedAtShare) stopped++;
            if (++arrived === count) settle();
        },
        retryShare: () => done,
    };
}
