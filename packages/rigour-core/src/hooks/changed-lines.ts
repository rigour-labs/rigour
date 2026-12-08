/**
 * The lines of a file an edit changed, from the file before and after it: what is left between the lines both share
 * at the start and the end, narrowed by the longest common subsequence when that is small enough to work out.
 */
const MAX_CELLS = 4_000_000;

/** 1-based line numbers of `after` that `before` does not have in the same order. */
export function changedLines(before: string, after: string): Set<number> {
    const [old, now] = [before.split('\n'), after.split('\n')];
    let start = 0;
    while (start < old.length && start < now.length && old[start] === now[start]) start++;
    let end = 0;
    while (end < old.length - start && end < now.length - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end++;
    const [a, b] = [old.slice(start, old.length - end), now.slice(start, now.length - end)];
    const kept = a.length * b.length <= MAX_CELLS ? common(a, b) : new Set<number>();
    const changed = new Set<number>();
    for (let i = 0; i < b.length; i++) if (!kept.has(i)) changed.add(start + i + 1);
    return changed;
}

/** Indexes into `b` of a longest common subsequence of `a` and `b`. */
function common(a: string[], b: string[]): Set<number> {
    const lengths = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) lengths[i][j] = a[i] === b[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
    const kept = new Set<number>();
    for (let i = 0, j = 0; i < a.length && j < b.length;) {
        if (a[i] === b[j]) {
            kept.add(j);
            i++;
            j++;
        } else if (lengths[i + 1][j] >= lengths[i][j + 1]) i++;
        else j++;
    }
    return kept;
}
