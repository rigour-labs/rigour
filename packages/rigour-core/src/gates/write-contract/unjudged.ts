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

/** The note a write's bound carries, when the reason it is not judged is that bound. */
export function boundNote(reason: UnjudgedReason, note: string | undefined): Pick<UnjudgedWrite, 'note'> {
    return reason === 'limit' && note ? { note } : {};
}

/** What a reason is said as. */
export function unjudgedLabel(reason: UnjudgedReason): string {
    return LABELS[reason];
}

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
    return [...counts].map(([label, count]) => (counts.size === 1 ? label : `${label} (${count})`)).join('; ');
}

/** By check, only the writes on a line the change touched (any of the lines they are written on); undefined when none are left. */
function unjudgedInChange(byCheck: Record<string, UnjudgedWrite[]> | undefined, changedLines: Record<string, Set<number>>): Record<string, UnjudgedWrite[]> | undefined {
    const kept = Object.entries(byCheck ?? {})
        .map(([check, writes]) => [check, writes.filter(write => write.lines.some(line => changedLines[write.file]?.has(line)))] as const)
        .filter(([, writes]) => writes.length > 0);
    return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

/**
 * A check that did not apply (no migrations) counts against the change only when the change touched a write it saw;
 * then it is said instead of those writes, never beside them. Returns what is left of both.
 */
export function inapplicableInChange(inapplicable: Record<string, string> | undefined, byCheck: Record<string, UnjudgedWrite[]> | undefined, changedLines: Record<string, Set<number>>): { inapplicable?: Record<string, string>; unjudged?: Record<string, UnjudgedWrite[]> } {
    const inChange = unjudgedInChange(byCheck, changedLines) ?? {};
    const kept = Object.entries(inapplicable ?? {}).filter(([check]) => inChange[check]);
    const unjudged = Object.entries(inChange).filter(([check]) => !inapplicable?.[check]);
    return { ...(kept.length ? { inapplicable: Object.fromEntries(kept) } : {}), ...(unjudged.length ? { unjudged: Object.fromEntries(unjudged) } : {}) };
}
