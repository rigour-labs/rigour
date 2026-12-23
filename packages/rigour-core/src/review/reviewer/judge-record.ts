/**
 * What this repository has seen of each judge, and the order it puts them in (review.reviewer.judge_order: record):
 *
 *   what people did with its findings   fixed them, or dismissed them as not a bug (`rigour dismiss`);
 *   its usage limit                     when its own run said it was at, or nearly at, the plan's limit.
 *
 * Facts only, never a model's opinion of a judge, and never a judge's opinion of itself. The order is the listed one,
 * with a judge moved back for a reason that can be said in a line. None is ever removed: a judge that is the only one
 * left still reviews.
 */
import type { ReviewerName } from './adapters.js';
import type { OpenItem } from './verdict.js';

/** Findings of one judge, on one model, that people had settled by one review: fixed (held) or dismissed (disproved). `ids`: which, so none counts twice. */
export interface JudgeCheck { at: string; judge: ReviewerName; model?: string; held: number; disproved: number; ids: string[] }
/** The time (ms) until which a judge's plan has no room left; `null` once a run showed that it has again. */
export interface JudgeLimit { at: string; judge: ReviewerName; until: number | null }
export type JudgeEntry = JudgeCheck | JudgeLimit;

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** How far back findings count: a judge moved back for old findings gets its place again. */
const WINDOW_MS = 60 * DAY_MS;
/** Settled findings a judge needs before its record can move it. */
const MIN_CHECKED = 5;
/** How far behind the best judge, as a share of settled findings that were fixed, one must be to go after it. */
const BEHIND = 0.15;
/** What a judge with nothing settled yet counts as: 3 of 4 fixed. It fades as people settle its findings. */
const PRIOR = { held: 3, checked: 4 };
/** The share of a plan's window a run must report as used to count as nearly out. */
const NEARLY_OUT = 0.9;
/** A reset further away than any plan's window, or none given, is not believed: the judge sits out an hour. */
const LONGEST_WINDOW_MS = 8 * DAY_MS;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface UsageLimit { until: number; /** The plan refused the run; false when it is only nearly used up, or the run went on as paid extra usage. */ reached: boolean }

/**
 * The plan limit a run's own output reports, or undefined: Claude Code's `rate_limit_event`, Codex's usage limit error.
 * Only the CLI's own events are read, never an answer or a file the judge read. The other judges report none.
 */
export function usageLimit(judge: ReviewerName, stdout: string, now = Date.now()): UsageLimit | undefined {
    if (judge !== 'claude' && judge !== 'codex') return undefined;
    const events = stdout.split('\n').flatMap((line): any[] => {
        try {
            return [JSON.parse(line)];
        } catch {
            return [];
        }
    });
    const believed = (until: number | undefined) => (until !== undefined && until > now && until - now < LONGEST_WINDOW_MS ? until : now + HOUR_MS);
    if (judge === 'codex') {
        const said = events.filter(e => e?.type === 'error' || e?.type === 'turn.failed').map(e => String(e.message ?? e.error?.message ?? '')).find(message => /hit your usage limit/i.test(message));
        return said === undefined ? undefined : { until: believed(codexReset(said, now)), reached: true };
    }
    // The last word on each of the plan's windows (five hours, a week); the one that lasts longest decides.
    const windows = new Map<string, any>();
    for (const e of events) if (e?.type === 'rate_limit_event' && e.rate_limit_info) windows.set(String(e.rate_limit_info.rateLimitType), e.rate_limit_info);
    const out = [...windows.values()].filter(w => w.status === 'rejected' || (w.status === 'allowed_warning' && w.utilization >= NEARLY_OUT));
    if (!out.length) return undefined;
    return { until: Math.max(...out.map(w => believed(typeof w.resetsAt === 'number' ? w.resetsAt * 1000 : undefined))), reached: out.some(w => w.status === 'rejected' && !w.isUsingOverage) };
}

/** "try again at 3:45 PM", or "at Dec 25th, 2026 3:45 PM" on another day, in this machine's time zone as Codex writes it. */
function codexReset(said: string, now: number): number | undefined {
    const match = /try again at (?:([A-Z][a-z]{2}) (\d{1,2})[a-z]{2}, (\d{4}) )?(\d{1,2}):(\d{2}) ([AP])M/.exec(said);
    if (!match) return undefined;
    const [, month, day, year, hour, minute, half] = match;
    const at = month ? new Date(Number(year), MONTHS.indexOf(month), Number(day)) : new Date(now);
    at.setHours((Number(hour) % 12) + (half === 'P' ? 12 : 0), Number(minute), 0, 0);
    return at.getTime();
}

/**
 * What people did with each judge's own findings since the last review: fixed, or dismissed as not a bug. A finding both
 * judges raised counts for both; one an earlier review counted is not counted again.
 */
export function settledFindings(fixed: OpenItem[], dismissed: OpenItem[], entries: JudgeEntry[], modelOf: (judge: ReviewerName) => string | undefined, at = new Date().toISOString()): JudgeCheck[] {
    const counted = new Set(entries.flatMap(e => ('ids' in e ? e.ids.map(id => `${e.judge} ${id}`) : [])));
    const checks = new Map<ReviewerName, JudgeCheck>();
    for (const [items, outcome] of [[fixed, 'held'], [dismissed, 'disproved']] as const) {
        for (const item of items.filter(i => i.kind === 'finding' && i.reviewer)) {
            for (const judge of judgesNamed(item.reviewer!)) {
                if (counted.has(`${judge} ${item.id}`)) continue;
                counted.add(`${judge} ${item.id}`);
                const model = modelOf(judge);
                const check = checks.get(judge) ?? { at, judge, ...(model ? { model } : {}), held: 0, disproved: 0, ids: [] };
                check[outcome]++;
                check.ids.push(item.id);
                checks.set(judge, check);
            }
        }
    }
    return [...checks.values()];
}

/** The judges a label names: "claude+cursor" is a finding both raised. */
function judgesNamed(label: string): ReviewerName[] {
    return [...new Set(label.split('+').map(name => name.split(/[: ]/)[0] as ReviewerName))];
}

/** The judges whose plan has no room now, each with when it has again. */
export function limitedJudges(entries: JudgeEntry[], now = Date.now()): Map<ReviewerName, number> {
    const limited = new Map<ReviewerName, number>();
    for (const entry of entries) {
        if (!('until' in entry)) continue;
        if (entry.until !== null && entry.until > now) limited.set(entry.judge, entry.until);
        else limited.delete(entry.judge);
    }
    return limited;
}

/** The listed judges in the order their record puts them, and why each one that was moved back was. */
export function rankJudges(listed: ReviewerName[], entries: JudgeEntry[], modelOf: (judge: ReviewerName) => string | undefined, now = Date.now()): { order: ReviewerName[]; moved: Map<ReviewerName, string> } {
    const limited = limitedJudges(entries, now);
    const records = new Map(listed.map(judge => {
        // Another model is another judge: its findings say nothing about this one's.
        const checks = entries.filter((e): e is JudgeCheck => 'ids' in e && e.judge === judge && e.model === modelOf(judge) && now - Date.parse(e.at) < WINDOW_MS);
        const held = checks.reduce((sum, c) => sum + c.held, 0);
        const checked = held + checks.reduce((sum, c) => sum + c.disproved, 0);
        return [judge, { held, checked, share: (held + PRIOR.held) / (checked + PRIOR.checked) }] as const;
    }));
    const best = Math.max(...listed.filter(judge => !limited.has(judge)).map(judge => records.get(judge)!.share));
    const moved = new Map<ReviewerName, string>();
    for (const judge of listed) {
        const { held, checked, share } = records.get(judge)!;
        const until = limited.get(judge);
        if (until !== undefined) moved.set(judge, `${judge}'s plan has little or no room until ${untilText(until)}`);
        else if (checked >= MIN_CHECKED && best - share > BEHIND) moved.set(judge, `people fixed ${held} of ${judge}'s last ${checked} settled findings and dismissed the rest as not a bug`);
    }
    const place = (judge: ReviewerName) => (limited.has(judge) ? 2 : moved.has(judge) ? 1 : 0);
    return { order: [...listed].sort((a, b) => place(a) - place(b)), moved };
}

export function untilText(until: number): string {
    return `${new Date(until).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}
