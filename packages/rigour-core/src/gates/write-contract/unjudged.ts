/**
 * Writes the check saw and could not judge, and why. Abstaining is not verifying: these are reported beside the
 * findings (never as one, never deciding a run), and a review's readiness says the check did not verify them.
 */
export const UNJUDGED_REASONS = ['shape', 'table', 'schema', 'limit', 'client', 'type'] as const;
export type UnjudgedReason = typeof UNJUDGED_REASONS[number];

export interface UnjudgedWrite {
    file: string;
    line: number;
    /** Lines the write and the rows it follows are written on, as a finding's are. */
    lines: number[];
    reason: UnjudgedReason;
    /** What to say instead of the reason's label (a bound the change's own reach went past). */
    note?: string;
}

const LABELS: Record<UnjudgedReason, string> = {
    shape: 'rows built elsewhere',
    table: 'table not read from the migrations',
    schema: 'table in more than one schema, or a schema set at runtime',
    limit: 'too far to follow',
    client: 'client not traced to supabase-js',
    type: 'a column of a domain type',
};

type Reasons = Pick<UnjudgedWrite, 'reason' | 'note'>[];

/** `1 write not judged: rows built elsewhere`. */
export function unjudgedSummary(writes: Reasons): string {
    return `${unjudgedCount(writes)}: ${unjudgedReasons(writes)}`;
}

/** `2 writes not judged`. */
export function unjudgedCount(writes: Reasons): string {
    return `${writes.length} write${writes.length === 1 ? '' : 's'} not judged`;
}

/** Why: one reason, or a count per reason when there are several. */
export function unjudgedReasons(writes: Reasons): string {
    const counts = new Map<string, number>();
    for (const write of writes) {
        const label = write.note ?? LABELS[write.reason];
        counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return [...counts].map(([label, count]) => (counts.size === 1 ? label : `${count} ${label}`)).join(', ');
}

/** By check, only the writes on a line the change touched (any of the lines they are written on); undefined when none are left. */
export function unjudgedInChange(byCheck: Record<string, UnjudgedWrite[]> | undefined, changedLines: Record<string, Set<number>>): Record<string, UnjudgedWrite[]> | undefined {
    const kept = Object.entries(byCheck ?? {})
        .map(([check, writes]) => [check, writes.filter(write => write.lines.some(line => changedLines[write.file]?.has(line)))] as const)
        .filter(([, writes]) => writes.length > 0);
    return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}
