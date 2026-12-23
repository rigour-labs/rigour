import { describe, expect, it } from 'vitest';
import type { ReviewerName } from './adapters.js';
import { chooseRoute, routeLine, type RouteChange, type RouteSettings } from './routing.js';

const settings = (over: Partial<RouteSettings> = {}): RouteSettings => ({ judges: ['claude', 'codex'], mode: 'full', full: false, escalate: 'risk', cheap: { claude: 'haiku' }, ...over });
const change = (over: Partial<RouteChange> = {}): RouteChange => ({ humanReviews: 0, goal: false, required: false, migration: false, securityChecks: 0, risky: 0, carried: () => 0, ...over });
const route = (over: Partial<RouteSettings> = {}, facts: Partial<RouteChange> = {}) => chooseRoute(settings(over), change(facts), [], undefined);

describe('the route with both switches on', () => {
    it('gives a change with no risk signal one judge on the cheap model', () => {
        const quiet = route();
        expect(quiet).toMatchObject({ judges: ['claude'], tier: { tier: 'cheap' }, keys: ['tier haiku'] });
        expect(quiet.record).toMatchObject({ judges: 1, model: 'cheap', line: 'one judge on the cheap model (haiku): no risk signal' });
    });

    it("gives a change with a signal that is not a risky function or a review one judge on the team's model", () => {
        const migration = route({}, { migration: true });
        expect(migration).toMatchObject({ judges: ['claude'], tier: { tier: 'strong' }, keys: ['tier strong'] });
        expect(migration.record!.line).toBe("one judge on the team's model: no risky changed function and no human review; the change adds or edits a migration");
    });

    it('gives a risky change every judge', () => {
        for (const [facts, why] of [[{ risky: 2 }, '2 risky changed function(s)'], [{ humanReviews: 1 }, '1 human review(s) to check'], [{ risky: undefined }, 'could not score this change']] as const) {
            const risky = route({}, facts);
            expect(risky.judges, why).toEqual(['claude', 'codex']);
            expect(risky.tier, why).toBeUndefined();
            expect(risky.record!.line).toMatch(/^2 judges on the team's model: /);
            expect(risky.record!.line).toContain(why);
        }
        expect(route({ full: true }).record!.line).toBe("2 judges on the team's model: --full asks every judge");
    });

    it('says why there is one judge when escalate: risk has none to add', () => {
        expect(route({ judges: ['claude'], mode: 'single' }, { risky: 1 }).record!.line).toContain('mode single asks one judge: escalate: risk adds judges in full mode only');
        expect(route({ judges: ['claude'] }, { risky: 1 }).record!.line).toContain('only claude could run');
    });

    it('never gives the cheap model items to carry, as the judge it chose would carry them', () => {
        const asked: ReviewerName[][] = [];
        const carrying = route({}, { carried: judges => (asked.push(judges), 2) });
        expect(carrying.tier).toMatchObject({ tier: 'strong', why: '2 open item(s) carried from the last verdict' });
        expect(asked).toEqual([['claude']]);
    });
});

describe('each switch alone does what it did', () => {
    it('both off: every judge, no route and no key', () => {
        expect(route({ escalate: 'always', cheap: {} }, { risky: 1 })).toEqual({ judges: ['claude', 'codex'], keys: [] });
    });

    it('escalate: risk: judges by risk, and no tier', () => {
        expect(route({ cheap: {} })).toMatchObject({ judges: ['claude'], escalation: 'no risky changed function and no human review: one judge (review.reviewer.escalate: risk)', keys: [] });
        const risky = route({ cheap: {} }, { risky: 1 });
        expect(risky).toMatchObject({ judges: ['claude', 'codex'], escalation: '1 risky changed function(s)' });
        expect(risky.record!.line).toBe('2 judges: 1 risky changed function(s)');
    });

    it('tiers.cheap: the model by risk signal, one judge, never in cross mode', () => {
        const alone = { judges: ['claude'] as ReviewerName[], mode: 'single' as const, escalate: 'always' as const };
        expect(route(alone).tier).toMatchObject({ tier: 'cheap', model: 'haiku' });
        expect(route(alone, { risky: 1 }).tier).toMatchObject({ tier: 'strong' });
        expect(route({ ...alone, mode: 'cross' }).tier).toBeUndefined();
    });
});

it('says what happened to a route after it was chosen, on the same line', () => {
    const { record } = route();
    expect(routeLine({ ...record!, after: ["asked again on the team's model"] })).toBe(`${record!.line}; then asked again on the team's model`);
});
