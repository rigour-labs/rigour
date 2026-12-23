import { describe, expect, it } from 'vitest';
import type { ReviewerName } from './adapters.js';
import { chooseRoute, roomFor, routeLine, routesTogether, type RouteBudget, type RouteChange, type RouteSettings } from './routing.js';
import type { ReviewCost } from './store.js';
import { parseHunks } from './triage.js';

/** `files` new code files of about `chars` characters each, as a diff. */
const diffOf = (files: number, chars: number) => Array.from({ length: files }, (_, f) =>
    `diff --git a/src/f${f}.ts b/src/f${f}.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/f${f}.ts\n@@ -0,0 +1 @@\n+export const f${f} = '${'x'.repeat(chars)}';\n`).join('');
const small = parseHunks(diffOf(1, 100));
/** Three parts at the limit below. */
const large = parseHunks(diffOf(3, 9_000));
const LIMIT = 10_000;

const settings = (over: Partial<RouteSettings> = {}): RouteSettings => ({
    judges: ['claude', 'codex'], mode: 'full', full: false, orchestrate: true, escalate: 'risk', cheap: { claude: 'haiku' }, modelOf: () => undefined, limitOf: () => LIMIT, ...over,
});
const change = (over: Partial<RouteChange> = {}): RouteChange => ({
    hunks: small, humanReviews: 0, rulesAndLessons: 0, goal: false, required: false, migration: false, securityChecks: 0, risky: 0, shared: 1_000, since: () => undefined, ...over,
});
const budget = (over: Partial<RouteBudget> = {}): RouteBudget => ({ spent: { runs: 0, usd: 0 }, caps: { max_runs_per_day: 40, max_usd_per_day: 10, max_usd_per_review: 2 }, costs: [], baseline: undefined, ...over });
const shape = (route: ReturnType<typeof chooseRoute>) => ({ judges: route.judges, passes: route.passes.length, tier: route.tier?.tier });
/** One orchestrated review that saved `chars`. */
const saved = (chars: number): ReviewCost => ({ at: '', mode: 'orchestrator', lines: 1, projectedSingleChars: chars, actualChars: 0, actualUsd: 0, runs: 0 });

describe('the route with every switch on', () => {
    it('gives a change with no risk signal one judge on the cheap model, in one pass', () => {
        const route = chooseRoute(settings(), change(), budget());
        expect(shape(route)).toEqual({ judges: ['claude'], passes: 1, tier: 'cheap' });
        expect(route.record).toMatchObject({ judges: 1, passes: 1, model: 'cheap', parts: ['correctness', 'cleanup'] });
        expect(route.record!.line).toBe('one judge on the cheap model (haiku), one pass (correctness, cleanup): no risk signal');
    });

    it("gives a normal change, one with a signal that is not a risky function or a review, one judge on the team's model", () => {
        const route = chooseRoute(settings(), change({ migration: true }), budget());
        expect(shape(route)).toEqual({ judges: ['claude'], passes: 1, tier: 'strong' });
        expect(route.record!.line).toBe("one judge on the team's model, one pass (correctness, cleanup): no risky changed function and no human review; the change adds or edits a migration");
    });

    it('gives a risky change every judge, each doing the same parts', () => {
        for (const [facts, why] of [[{ risky: 2 }, '2 risky changed function(s)'], [{ humanReviews: 1 }, '1 human review(s) to check'], [{ risky: undefined }, 'could not score this change']] as const) {
            const route = chooseRoute(settings(), change(facts), budget());
            expect(route.judges, why).toEqual(['claude', 'codex']);
            expect(route.passes, why).toHaveLength(1);
            expect(route.tier, why).toBeUndefined();
            expect(route.record!.line).toMatch(/^2 judges on the team's model, one pass each \(/);
            expect(route.record!.line).toContain(why);
        }
        expect(chooseRoute(settings({ full: true }), change(), budget()).record!.line).toContain('2 judges on the team\'s model, one pass each (correctness, cleanup): --full asks every judge');
    });

    it('splits a change too large for one run with nothing saved before, for each judge', () => {
        const quiet = chooseRoute(settings(), change({ hunks: large }), budget());
        expect(shape(quiet)).toEqual({ judges: ['claude'], passes: 3, tier: 'cheap' });
        expect(quiet.plan).toBe("over the judge's limit: 3 parts");
        const risky = chooseRoute(settings(), change({ hunks: large, risky: 1 }), budget());
        expect(shape(risky)).toEqual({ judges: ['claude', 'codex'], passes: 3, tier: undefined });
        expect(risky.record!.line).toMatch(/^2 judges on the team's model, 3 passes each \(correctness, cleanup\): 1 risky changed function\(s\); over the judge's limit: 3 parts$/);
    });

    it('runs no judge when there is nothing for a model to review', () => {
        const route = chooseRoute(settings(), change({ hunks: parseHunks('diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml\n--- a/pnpm-lock.yaml\n+++ b/pnpm-lock.yaml\n@@ -1 +1 @@\n-a\n+b\n'), risky: undefined }), budget());
        expect(route.passes).toEqual([]);
        expect(route.record).toMatchObject({ judges: 0, passes: 0, line: 'no judge: nothing for a model to review' });
    });

    it("holds every judge to the smallest judge's limit, so they do the same passes", () => {
        const route = chooseRoute(settings({ limitOf: (judge: ReviewerName) => (judge === 'codex' ? LIMIT : 1_000_000) }), change({ hunks: large, risky: 1 }), budget());
        expect(route.limit).toEqual({ judge: 'codex', chars: LIMIT });
        expect(route.passes).toHaveLength(3);
        expect(chooseRoute(settings({ limitOf: (judge: ReviewerName) => (judge === 'codex' ? LIMIT : 1_000_000) }), change({ hunks: large }), budget()).passes).toHaveLength(1); // codex is not asked
    });

    it('says why there is one judge when escalate: risk has none to add', () => {
        expect(chooseRoute(settings({ judges: ['claude'], mode: 'single' }), change({ risky: 1 }), budget()).record!.line).toContain('mode single asks one judge: escalate: risk adds judges in full or panel mode only');
        expect(chooseRoute(settings({ judges: ['claude'] }), change({ risky: 1 }), budget()).record!.line).toContain('only claude could run');
    });
});

describe('a route the caps cannot pay for in full', () => {
    const risky = change({ hunks: large, risky: 1 });
    const runs = (left: number) => budget({ spent: { runs: 40 - left, usd: 0 } });

    it('gives up the second opinion first, then the split, and says what it left out', () => {
        expect(shape(chooseRoute(settings(), risky, runs(6)))).toMatchObject({ judges: ['claude', 'codex'], passes: 3 });
        const oneJudge = chooseRoute(settings(), risky, runs(5));
        expect(shape(oneJudge)).toMatchObject({ judges: ['claude'], passes: 3 });
        expect(oneJudge.record!.line).toContain('the caps leave 5 run(s), not 6: one judge, 3 passes');
        const onePass = chooseRoute(settings(), risky, runs(2));
        expect(shape(onePass)).toMatchObject({ judges: ['claude'], passes: 1 });
        expect(onePass.record!.line).toContain("over the judge's limit: 3 parts; the caps leave 2 run(s), not 6: one judge, one pass");
        expect(onePass.record!.needs!.runs).toBe(6);
        // A second judge the caps leave no run for never puts the cheap model on a risky change.
        expect(onePass.tier).toBeUndefined();
    });

    it("splits only where each run's share of the review's own cap pays for reading its part once", () => {
        // Each part is about 10,000 characters, 2,500 tokens: a cent and a quarter to read at $5 a million.
        const capped = (usd: number, day = 10) => chooseRoute(settings(), risky, budget({ caps: { max_runs_per_day: 40, max_usd_per_day: day, max_usd_per_review: usd } }));
        expect(shape(capped(0.1))).toMatchObject({ judges: ['claude', 'codex'], passes: 3 });
        expect(shape(capped(0.05))).toMatchObject({ judges: ['claude'], passes: 3 });
        expect(shape(capped(0.02))).toMatchObject({ judges: ['claude'], passes: 1 });
        expect(shape(capped(2, 0.05))).toMatchObject({ judges: ['claude'], passes: 3 }); // the day's cap counts the same
        expect(capped(0.02).record!.line).toContain('the caps leave $0.02, too little for 6 runs');
    });

    it('is keyed apart from the whole route, and is over once the caps leave room for it', () => {
        const cut = chooseRoute(settings(), risky, runs(2));
        const whole = chooseRoute(settings(), risky, runs(40));
        expect(cut.keys.taken).not.toEqual(whole.keys.taken);
        expect(cut.keys.whole).toEqual(whole.keys.whole);
        expect(roomFor(cut.record!.needs!, runs(2))).toBe(false);
        expect(roomFor(cut.record!.needs!, runs(6))).toBe(true);
        expect(whole.record!.needs).toBeUndefined();
    });
});

describe('a delta review', () => {
    it('routes the new commits only, in one pass, and never gives the cheap model items to carry', () => {
        const since = (carried: number, hunks = small) => () => ({ hunks, carried });
        const clean = chooseRoute(settings(), change({ hunks: large, since: since(0) }), budget());
        expect(shape(clean)).toEqual({ judges: ['claude'], passes: 1, tier: 'cheap' });
        expect(clean.hunks).toBe(small);
        expect(chooseRoute(settings(), change({ hunks: large, since: since(2) }), budget()).tier).toMatchObject({ tier: 'strong', why: '2 open item(s) carried from the last verdict' });
        const big = chooseRoute(settings(), change({ hunks: large, since: since(0, large) }), budget());
        expect(big.passes).toHaveLength(1);
        expect(big.plan).toBe("over the judge's limit; a delta review is one pass");
    });

    it('asks what is left for the judges it chose, since other judges review the whole change', () => {
        const since: RouteChange['since'] = judges => (judges.length === 1 ? { hunks: small, carried: 0 } : undefined);
        expect(chooseRoute(settings(), change({ hunks: large, risky: 1, since }), budget()).passes).toHaveLength(3);
        expect(chooseRoute(settings(), change({ hunks: large, since }), budget()).passes).toHaveLength(1);
    });
});

describe('each switch alone does what it did', () => {
    it('all off: every judge, no route and no key', () => {
        const route = chooseRoute(settings({ orchestrate: false, escalate: 'always', cheap: {} }), change({ hunks: large, risky: 1 }), budget());
        expect(route).toMatchObject({ judges: ['claude', 'codex'], passes: [], keys: { taken: [], whole: [] } });
        expect(route.record).toBeUndefined();
        expect(route.tier).toBeUndefined();
        expect(route.escalation).toBeUndefined();
    });

    it('escalate: risk: judges by risk, no parts, no tier, and no cap gives any up', () => {
        const alone = settings({ orchestrate: false, cheap: {} });
        const quiet = chooseRoute(alone, change({ hunks: large }), budget());
        expect(quiet).toMatchObject({ judges: ['claude'], passes: [], escalation: 'no risky changed function and no human review: one judge (review.reviewer.escalate: risk)', keys: { taken: [] } });
        const risky = chooseRoute(alone, change({ risky: 1 }), budget({ spent: { runs: 39, usd: 0 } }));
        expect(risky).toMatchObject({ judges: ['claude', 'codex'], escalation: '1 risky changed function(s)' });
        expect(risky.record!.line).toBe('2 judges: 1 risky changed function(s)');
    });

    it('tiers.cheap: the model by risk signal, one judge, never in cross mode', () => {
        const alone = settings({ judges: ['claude'], mode: 'single', orchestrate: false, escalate: 'always' });
        expect(chooseRoute(alone, change({ hunks: large }), budget()).tier).toMatchObject({ tier: 'cheap', model: 'haiku' });
        expect(chooseRoute(alone, change({ risky: 1 }), budget()).tier).toMatchObject({ tier: 'strong' });
        expect(chooseRoute({ ...alone, mode: 'cross' }, change(), budget()).tier).toBeUndefined();
    });

    it('the orchestrator: one judge, split only from what earlier reviews saved', () => {
        const alone = settings({ judges: ['claude'], escalate: 'always', cheap: {} });
        expect(routesTogether(alone)).toBe(false);
        const first = chooseRoute(alone, change({ hunks: large, risky: 1 }), budget());
        expect(first.passes).toHaveLength(1);
        expect(first.plan).toMatch(/^over the judge's limit; ledger 0 chars, split needs \d+ chars: one pass$/);
        expect(first.keys.taken).toEqual([]);
        expect(chooseRoute(alone, change({ hunks: large }), budget({ costs: [saved(1_000_000)] })).passes).toHaveLength(3);
        const capped = chooseRoute(alone, change({ hunks: large }), budget({ costs: [saved(1_000_000)], spent: { runs: 38, usd: 0 } }));
        expect(capped.passes).toHaveLength(1);
        expect(capped.plan).toBe('the caps leave one run, not 3: one pass');
        // A delta still plans the whole change, as it did.
        expect(chooseRoute(alone, change({ hunks: large, since: () => ({ hunks: small, carried: 0 }) }), budget()).hunks).toBe(large);
    });
});

it('says what happened to a route after it was chosen, on the same line', () => {
    const { record } = chooseRoute(settings(), change(), budget());
    expect(routeLine({ ...record!, after: ['no verdict from codex'] })).toBe(`${record!.line}; then no verdict from codex`);
});
