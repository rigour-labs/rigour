/**
 * The files a scoped context-drift run reads: its own, and a bounded sample of the repository for the picture they are
 * compared with (naming and import style are proportions, which an evenly spread sample keeps).
 */
/** How many files outside a scoped run's own give the repository-wide picture (naming, import style): enough for its proportions. */
const PICTURE_SAMPLE = 2000;

/** The scoped files, and at most PICTURE_SAMPLE of the others, spread evenly across the sorted list (the same on both passes). */
export function withSampledPicture(files: string[], scoped: Set<string>): string[] {
    const own = files.filter(file => scoped.has(file));
    const others = files.filter(file => !scoped.has(file));
    if (others.length <= PICTURE_SAMPLE) return files;
    const stride = others.length / PICTURE_SAMPLE;
    return [...own, ...Array.from({ length: PICTURE_SAMPLE }, (_, i) => others[Math.floor(i * stride)])];
}
