/**
 * The route a change takes through the review: how many judges, and on which model, decided once, before any run, by one
 * function, from the settings and facts about the change. Never by a model.
 *
 * Two switches, each off by default, each unchanged when it is the only one on:
 *   escalate: risk   more judges only for a risky change;
 *   tiers.cheap      a cheaper model for a change with no risk signal (tiering.ts).
 */
import type { ReviewerName } from './adapters.js';
import type { CostBaseline, ReviewCost } from './store.js';
import { chooseTier, type TierDecision, type TierFacts } from './tiering.js';

export interface RouteSettings {
    /** The judges that could review this change, in order: with `escalate: risk` the ones a risky change gets. */
    judges: ReviewerName[];
    mode: 'single' | 'cross' | 'full';
    /** `rigour review --full`: every judge, whatever the risk. */
    full: boolean;
    escalate: 'always' | 'risk';
    /** The cheap model per judge (review.reviewer.tiers.cheap); empty when tiering is off. */
    cheap: Record<string, string>;
}

export interface RouteChange extends Omit<TierFacts, 'carried'> {
    /** Open items these judges would carry from the last verdict (a delta review); 0 when they review the whole change. */
    carried: (judges: ReviewerName[]) => number;
}

/** The route as the verdict, the record and the output keep it. */
export interface RouteRecord {
    judges: number;
    /** With tiering on: the cheap model or the team's. */
    model?: 'cheap' | 'team';
    why: { judges: string; model?: string };
    /** The route and why, in one line. */
    line: string;
    /** What happened to it once it ran. */
    after?: string[];
}

export interface Route {
    judges: ReviewerName[];
    tier?: TierDecision;
    /** With `escalate: risk` and more than one judge to choose from: why one or all of them. */
    escalation?: string;
    /** What the verdict's keys hold of the route taken. */
    keys: string[];
    record?: RouteRecord;
}

/** The route for one change. */
export function chooseRoute(settings: RouteSettings, change: RouteChange, costs: ReviewCost[], baseline: CostBaseline | undefined): Route {
    const { judges, why, escalation } = judgesFor(settings, change);
    // One judge only: several are there because the change is risky, or because --full asked for every one of them. Mode
    // cross picks its judge for its vendor, and keeps the team's model.
    const tier = judges.length === 1 && settings.mode !== 'cross' ? chooseTier(settings.cheap, judges[0], { ...change, carried: change.carried(judges) }, costs, baseline) : undefined;
    const route: Route = { judges, ...(tier ? { tier } : {}), ...(escalation ? { escalation } : {}), keys: tier ? [`tier ${tier.model ?? tier.tier}`] : [] };
    const routes = settings.escalate === 'risk' || !!settings.cheap[settings.judges[0]];
    return routes ? { ...route, record: recordOf(settings, route, why) } : route;
}

/** The route and why in one line, with what happened to it once it ran. */
export function routeLine(route: RouteRecord): string {
    return [route.line, ...(route.after ?? [])].join('; then ');
}

/** Which judges review: every one there is, or one when `escalate: risk` finds nothing a second opinion could change. */
function judgesFor(settings: RouteSettings, change: RouteChange): { judges: ReviewerName[]; why: string; escalation?: string } {
    const { judges } = settings;
    if (settings.escalate !== 'risk') return { judges, why: `mode ${settings.mode}` };
    if (judges.length === 1) return { judges, why: settings.mode === 'full' ? `only ${judges[0]} could run` : `mode ${settings.mode} asks one judge: escalate: risk adds judges in full mode only` };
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

function recordOf(settings: RouteSettings, { tier, judges }: Route, judgesWhy: string): RouteRecord {
    const tiered = !!settings.cheap[settings.judges[0]];
    const cheap = tier?.tier === 'cheap';
    const why = {
        judges: judgesWhy,
        ...(tiered ? { model: !tier ? judgesWhy : tier.disabled ? `${tier.why}: ${tier.disabled}` : cheap ? 'no risk signal' : tier.why } : {}),
    };
    const who = judges.length === 1 ? 'one judge' : `${judges.length} judges`;
    const model = !tiered ? '' : cheap ? ` on the cheap model (${tier!.model})` : " on the team's model";
    // The cheap model's reason already says that nothing about the change is risky.
    const reasons = new Set([...(cheap ? [] : [why.judges]), why.model].filter((reason): reason is string => !!reason));
    return { judges: judges.length, ...(tiered ? { model: cheap ? 'cheap' as const : 'team' as const } : {}), why, line: `${who}${model}: ${[...reasons].join('; ')}` };
}
