/**
 * The route a change takes through the review: which parts of it run, on which model, by how many judges and in how many
 * passes, decided once, before any run, by one function, from the settings and facts about the change. Never by a model.
 *
 * Three switches, each off by default, each unchanged when it is the only one on:
 *   escalate: risk   more judges only for a risky change;
 *   tiers.cheap      a cheaper model for a change with no risk signal (tiering.ts);
 *   orchestrator     only the parts a change needs (triage.ts), one judge, split only from past savings (orchestrator.ts).
 * With the orchestrator and either of the others on, they are one plan (routesTogether): the judges `escalate: risk` adds
 * each do the orchestrated parts, and a change too large for one run is split inside the review's own caps, whatever
 * earlier reviews saved. When the caps cannot pay for all of it, the whole change read by one judge comes before a second
 * opinion, and one pass comes last; the route says what it left out.
 */
import { priceTokens } from '../../inference/pricing.js';
import type { ReviewerName } from './adapters.js';
import { MIN_RUN_USD, overBudget, type Caps } from './caps.js';
import { CHARS_PER_TOKEN, formatLedger, ledger, SPECIALISTS, splitNeeds } from './orchestrator.js';
import type { CostBaseline, DaySpend, ReviewCost } from './store.js';
import { chooseTier, type TierDecision, type TierFacts } from './tiering.js';
import { MAX_PARTS, planPasses, reviewable, triage, type Hunk, type Pass } from './triage.js';

/** In the verdict's keys only with the switches on together: raised by hand when the plan they make changes. */
export const ROUTES_KEY = 'routes 1';

export interface RouteSettings {
    /** The judges that could review this change, in order: with `escalate: risk` the ones a risky change gets. */
    judges: ReviewerName[];
    mode: 'single' | 'cross' | 'full';
    /** `rigour review --full`: every judge, whatever the risk. */
    full: boolean;
    orchestrate: boolean;
    escalate: 'always' | 'risk';
    /** The cheap model per judge (review.reviewer.tiers.cheap); empty when tiering is off. */
    cheap: Record<string, string>;
    /** The team's model for a judge, when Rigour knows it: what a run's reading is priced at. */
    modelOf: (judge: ReviewerName) => string | undefined;
    /** The most diff one pass of this judge is given. */
    limitOf: (judge: ReviewerName) => number;
}

export interface RouteChange extends Omit<TierFacts, 'carried'> {
    hunks: Hunk[];
    rulesAndLessons: number;
    /** Characters every run is given besides its diff. */
    shared: number;
    /** What is left to review since the last verdict, when these judges can build on it (a delta review); else the whole change is. */
    since: (judges: ReviewerName[]) => { hunks: Hunk[]; carried: number } | undefined;
}

/** What today's spend, the caps and past reviews allow. */
export interface RouteBudget { spent: DaySpend; caps: Caps; costs: ReviewCost[]; baseline: CostBaseline | undefined }

/** What a route would have taken when the caps cut it short: runs, and the least dollars they need. */
export interface RouteNeeds { runs: number; usd: number }

/** The route as the verdict, the record and the output keep it. */
export interface RouteRecord {
    judges: number;
    /** Passes each judge makes; 1 without the orchestrator, 0 when there is nothing for a model to review. */
    passes: number;
    /** The parts of the review picked for this change, with the orchestrator on. */
    parts?: string[];
    /** With tiering on: the cheap model or the team's. */
    model?: 'cheap' | 'team';
    why: { judges: string; model?: string; parts?: string; split?: string };
    /** Present when the caps cut the route short: what all of it needs. */
    needs?: RouteNeeds;
    /** The route and why, in one line. */
    line: string;
    /** What happened to it once it ran: a judge lost, a fallback. */
    after?: string[];
}

export interface Route {
    judges: ReviewerName[];
    /** The hunks the passes index: the whole change, or the new commits' in a delta review of a joint route. */
    hunks: Hunk[];
    parts: string[];
    /** What each judge runs, with the orchestrator on. */
    passes: Pass[];
    limit: { judge: ReviewerName; chars: number };
    /** Why the passes are what they are, when it is not simply that they fit. */
    plan?: string;
    tier?: TierDecision;
    /** With `escalate: risk` and more than one judge to choose from: why one or all of them. */
    escalation?: string;
    /** The judges it would have been without the caps. */
    whole: ReviewerName[];
    /** What the verdict's keys hold of the route taken, and of the one it would have been without the caps. */
    keys: { taken: string[]; whole: string[] };
    record?: RouteRecord;
}

/** Whether the switches make one plan: the orchestrator, with `escalate: risk` or a cheap model for the first judge. */
export function routesTogether(settings: Pick<RouteSettings, 'judges' | 'orchestrate' | 'escalate' | 'cheap'>): boolean {
    return settings.orchestrate && (settings.escalate === 'risk' || !!settings.cheap[settings.judges[0]]);
}

/** The route for one change. */
export function chooseRoute(settings: RouteSettings, change: RouteChange, budget: RouteBudget): Route {
    const together = routesTogether(settings);
    const choice = judgesFor(settings, change);
    const plan = (judges: ReviewerName[]) => planFor(settings, change, judges, together);
    let judges = choice.judges;
    let planned = plan(judges);
    // One judge only: several are there because the change is risky, or because --full asked for every one of them. Mode
    // cross picks its judge for its vendor, and keeps the team's model.
    const tier = judges.length === 1 && (settings.orchestrate || settings.mode !== 'cross') ? chooseTier(settings.cheap, judges[0], { ...change, carried: change.since(judges)?.carried ?? 0 }, budget.costs, budget.baseline) : undefined;
    let passes = planned.passes;
    let note = planned.note;
    const whole = { judges: judges.length, passes: passes.length };
    let needs: RouteNeeds | undefined;
    if (together && judges.length * passes.length > 1) {
        const modelOf = (judge: ReviewerName) => (tier?.tier === 'cheap' ? tier.model : settings.modelOf(judge));
        const least = (names: ReviewerName[], runs: Pass[]) => leastFor(names, runs, change.shared, modelOf);
        const wanted = least(judges, passes);
        const short = shortOf(wanted, budget);
        if (short) {
            needs = wanted;
            judges = judges.slice(0, 1);
            planned = plan(judges);
            const fits = !shortOf(least(judges, planned.passes), budget);
            passes = fits ? planned.passes : planned.combined;
            note = [planned.note, `${short}: one judge, ${passes.length === 1 ? 'one pass' : `${passes.length} passes`}`].filter(Boolean).join('; ');
        }
    } else if (settings.orchestrate && !together) {
        ({ passes, note } = fromSavings(planned, change, budget));
    }
    const tiered = [...(tier ? [`tier ${tier.model ?? tier.tier}`] : [])];
    const keyOf = (size: { judges: number; passes: number }) => [...tiered, ...(together ? [`route ${size.judges}x${size.passes}`] : [])];
    const route: Route = {
        judges, whole: choice.judges, hunks: planned.hunks, parts: planned.parts, passes, limit: planned.limit,
        ...(note ? { plan: note } : {}), ...(tier ? { tier } : {}), ...(choice.escalation ? { escalation: choice.escalation } : {}),
        keys: { taken: keyOf({ judges: judges.length, passes: passes.length }), whole: keyOf(whole) },
    };
    const routes = settings.orchestrate || settings.escalate === 'risk' || !!settings.cheap[settings.judges[0]];
    return routes ? { ...route, record: recordOf(settings, route, choice.why, needs) } : route;
}

/** Whether the caps now leave room for a route they once cut short: its verdict is then not the answer any more. */
export function roomFor(needs: RouteNeeds, budget: Pick<RouteBudget, 'spent' | 'caps'>): boolean {
    return !shortOf(needs, budget);
}

/** The route and why in one line, with what happened to it once it ran. */
export function routeLine(route: RouteRecord): string {
    return [route.line, ...(route.after ?? [])].join('; then ');
}

/** Which judges review: every one there is, or one when `escalate: risk` finds nothing a second opinion could change. */
function judgesFor(settings: RouteSettings, change: RouteChange): { judges: ReviewerName[]; why: string; escalation?: string } {
    const { judges } = settings;
    if (settings.escalate !== 'risk') return { judges, why: settings.orchestrate ? 'the orchestrator asks one judge' : `mode ${settings.mode}` };
    if (judges.length === 1) return { judges, why: settings.mode === 'full' ? `only ${judges[0]} could run` : `mode ${settings.mode} asks one judge: escalate: risk adds judges in full or panel mode only` };
    if (settings.full) return { judges, why: '--full asks every judge' };
    const risk = riskOf(change);
    if (risk) return { judges, why: risk, escalation: risk };
    const why = 'no risky changed function and no human review';
    return { judges: judges.slice(0, 1), why, escalation: `${why}: one judge (review.reviewer.escalate: risk)` };
}

/** Why a second opinion can change the outcome: a human review exists, or the router finds a risky changed function. */
function riskOf({ humanReviews, risky }: RouteChange): string | undefined {
    if (humanReviews > 0) return `${humanReviews} human review(s) to check`;
    if (risky === undefined) return 'the risk router could not score this change, so every judge reviews it';
    return risky > 0 ? `${risky} risky changed function(s)` : undefined;
}

interface Planned { hunks: Hunk[]; parts: string[]; limit: Route['limit']; passes: Pass[]; combined: Pass[]; split?: Pass[]; note?: string }

/** The passes these judges would each make: every judge the same ones, held to the smallest judge's limit. */
function planFor(settings: RouteSettings, change: RouteChange, judges: ReviewerName[], together: boolean): Planned {
    const limit = judges.map(judge => ({ judge, chars: settings.limitOf(judge) })).reduce((a, b) => (b.chars < a.chars ? b : a));
    const since = together ? change.since(judges) : undefined;
    const hunks = since?.hunks ?? change.hunks;
    if (!settings.orchestrate) return { hunks, parts: [], limit, passes: [], combined: [] };
    const picked = triage(hunks, change);
    const parts = SPECIALISTS.map(s => s.id).filter(id => picked.has(id));
    const { combined, split, needsParts } = planPasses(hunks, picked, SPECIALISTS, limit.chars);
    const one = combined ? [combined] : [];
    const base = { hunks, parts, limit, combined: one, ...(split ? { split } : {}) };
    if (needsParts) return { ...base, passes: one, note: `over the judge's limit; needs ${needsParts} parts > ${MAX_PARTS}: one pass` };
    if (!split) return { ...base, passes: one };
    // Every pass answers for the items carried from the last verdict, so a delta stays one pass: it is a few hundred lines at most.
    if (since) return { ...base, passes: one, note: "over the judge's limit; a delta review is one pass" };
    return { ...base, passes: split, note: `over the judge's limit: ${split.length} parts` };
}

/** The orchestrator alone: a split only from what earlier reviews saved, and one pass when the caps leave one run. */
function fromSavings(planned: Planned, change: RouteChange, { spent, caps, costs, baseline }: RouteBudget): { passes: Pass[]; note?: string } {
    if (!planned.split) return { passes: planned.passes, note: planned.note };
    const book = ledger(costs, baseline);
    const splitChars = planned.split.reduce((sum, pass) => sum + change.shared + pass.diff.length, 0);
    const needs = splitNeeds(splitChars, change.shared + reviewable(planned.hunks).chars, book.unit, baseline);
    const said = `ledger ${formatLedger(book.credit, book.unit)}, split needs ${formatLedger(needs, book.unit)}`;
    if (!(book.credit > 0 && book.credit >= needs)) return { passes: planned.combined, note: `over the judge's limit; ${said}: one pass` };
    // The daily caps, before any judge starts: room for one run but not every part is one combined pass.
    if (overBudget(spent, caps, planned.split.length) && !overBudget(spent, caps, 1)) return { passes: planned.combined, note: `the caps leave one run, not ${planned.split.length}: one pass` };
    return { passes: planned.split, note: `over the judge's limit; ${said}: ${planned.split.length} parts` };
}

/** The dearest input rate a judge's model is likely to have, in USD per million tokens: for a model Rigour has no price for. */
const DEAREST_INPUT = 5;

/**
 * The least these runs need. Runs started together get equal shares of the cap (caps.ts reviewBudget), so each share must
 * at least pay for reading the largest pass once: a run on less stops with no verdict, and is paid for all the same.
 */
function leastFor(judges: ReviewerName[], passes: Pass[], shared: number, modelOf: RouteSettings['modelOf']): RouteNeeds {
    const runs = judges.length * passes.length;
    const reading = judges.flatMap(judge => passes.map(pass => {
        const tokens = (shared + pass.diff.length) / CHARS_PER_TOKEN;
        return priceTokens(modelOf(judge) ?? '', tokens, 0) ?? (tokens * DEAREST_INPUT) / 1_000_000;
    }));
    return { runs, usd: runs * Math.max(MIN_RUN_USD, ...reading) };
}

/** Why the caps do not leave what `needs` takes, or nothing when they do. */
function shortOf(needs: RouteNeeds, { spent, caps }: Pick<RouteBudget, 'spent' | 'caps'>): string | undefined {
    const runs = Math.max(0, (caps.max_runs_per_day ?? Infinity) - spent.runs);
    if (runs < needs.runs) return `the caps leave ${runs} run(s), not ${needs.runs}`;
    const usd = Math.max(0, Math.min(caps.max_usd_per_review ?? Infinity, (caps.max_usd_per_day ?? Infinity) - spent.usd));
    return usd < needs.usd ? `the caps leave $${usd.toFixed(2)}, too little for ${needs.runs} runs` : undefined;
}

function recordOf(settings: RouteSettings, route: Route, judgesWhy: string, needs: RouteNeeds | undefined): RouteRecord {
    const { tier, judges, passes, parts, plan } = route;
    const tiered = !!settings.cheap[settings.judges[0]];
    const nothing = settings.orchestrate && passes.length === 0;
    const why = {
        judges: judgesWhy,
        ...(tiered ? { model: !tier ? judgesWhy : tier.disabled ? `${tier.why}: ${tier.disabled}` : tier.tier === 'cheap' ? 'no risk signal' : tier.why } : {}),
        ...(settings.orchestrate ? { parts: nothing ? 'nothing for a model to review' : 'picked from the diff, without a model' } : {}),
        ...(plan ? { split: plan } : {}),
    };
    const record = {
        judges: nothing ? 0 : judges.length, passes: settings.orchestrate ? passes.length : 1,
        ...(settings.orchestrate ? { parts } : {}), ...(tiered ? { model: tier?.tier === 'cheap' ? 'cheap' as const : 'team' as const } : {}), why, ...(needs ? { needs } : {}),
    };
    if (nothing) return { ...record, line: `no judge: ${why.parts}` };
    const who = judges.length === 1 ? 'one judge' : `${judges.length} judges`;
    const model = !tiered ? '' : tier?.tier === 'cheap' ? ` on the cheap model (${tier.model})` : " on the team's model";
    const each = judges.length === 1 ? '' : ' each';
    const run = settings.orchestrate ? `, ${passes.length === 1 ? 'one pass' : `${passes.length} passes`}${each} (${parts.join(', ')})` : '';
    // The cheap model's reason already says that nothing about the change is risky.
    const reasons = new Set([...(tier?.tier === 'cheap' ? [] : [why.judges]), why.model, why.split].filter((reason): reason is string => !!reason));
    return { ...record, line: `${who}${model}${run}: ${[...reasons].join('; ')}` };
}
