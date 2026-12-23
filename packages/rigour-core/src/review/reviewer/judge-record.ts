/**
 * What this repository has seen of each judge, and the order it puts them in (review.reviewer.judge_order: record):
 *
 *   its findings that held up   when a judge from another vendor checked them, in a panel or a second look;
 *   its usage limit             when its own run said it was at, or nearly at, the plan's limit.
 *
 * Facts only, never a model's opinion of a judge, and never a judge's opinion of itself. The order is the listed one,
 * with a judge moved back for a reason that can be said in a line. None is ever removed: a judge that is the only one
 * left still reviews.
 */
import { DISPUTED_BEFORE, type PanelItem } from './panel.js';
import type { ReviewerName, Vendor } from './adapters.js';

/** Findings of one judge, on one model, that another vendor's judge checked in one review. */
export interface JudgeCheck { at: string; judge: ReviewerName; model?: string; held: number; disproved: number }
/** The time (ms) until which a judge's plan has no room left; `null` once a run showed that it has again. */
export interface JudgeLimit { at: string; judge: ReviewerName; until: number | null }
export type JudgeEntry = JudgeCheck | JudgeLimit;

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** How far back checks count: a judge moved back for old findings gets its place again. */
const WINDOW_MS = 60 * DAY_MS;
/** Checked findings a judge needs before its record can move it. */
const MIN_CHECKED = 5;
/** How far behind the best judge, as a share of checked findings that held up, one must be to go after it. */
const BEHIND = 0.15;
/** What a judge nobody has checked yet counts as: 3 of 4 held up. It fades as real checks come in. */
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
 * What a review's checks said of each judge's findings: raised by it, then confirmed or refuted by judges of other
 * vendors with code that is there (raising the same finding unprompted confirms it). As many for as against, unsure or
 * no answer says nothing, and a judge's own vendor has no say.
 */
export function checksOf(items: PanelItem[], vendorOf: (judge: ReviewerName) => Vendor, modelOf: (judge: ReviewerName) => string | undefined, at = new Date().toISOString()): JudgeCheck[] {
    const checks = new Map<ReviewerName, JudgeCheck>();
    for (const item of items.flatMap(i => [i, ...(i.grouped ?? [])]).filter(i => i.note !== DISPUTED_BEFORE)) {
        const raisers = item.judges.flatMap(judgesNamed);
        for (const judge of raisers) {
            const others = [...raisers.map(by => ({ by, call: 'confirm' })), ...(item.cross ?? []).flatMap(c => judgesNamed(c.by).map(by => ({ by, call: c.call as string })))].filter(o => vendorOf(o.by) !== vendorOf(judge));
            const balance = others.filter(o => o.call === 'confirm').length - others.filter(o => o.call === 'refute').length;
            if (balance === 0) continue;
            const model = modelOf(judge);
            const check = checks.get(judge) ?? { at, judge, ...(model ? { model } : {}), held: 0, disproved: 0 };
            check[balance > 0 ? 'held' : 'disproved']++;
            checks.set(judge, check);
        }
    }
    return [...checks.values()];
}

/** The judges a label names: "codex second look" is codex, and "claude+cursor" is a finding both raised. */
export function judgesNamed(label: string): ReviewerName[] {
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
        const checks = entries.filter((e): e is JudgeCheck => 'held' in e && e.judge === judge && e.model === modelOf(judge) && now - Date.parse(e.at) < WINDOW_MS);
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
        else if (checked >= MIN_CHECKED && best - share > BEHIND) moved.set(judge, `${held} of ${checked} of ${judge}'s findings held up when another vendor's judge checked them`);
    }
    const place = (judge: ReviewerName) => (limited.has(judge) ? 2 : moved.has(judge) ? 1 : 0);
    return { order: [...listed].sort((a, b) => place(a) - place(b)), moved };
}

export function untilText(until: number): string {
    return `${new Date(until).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}
