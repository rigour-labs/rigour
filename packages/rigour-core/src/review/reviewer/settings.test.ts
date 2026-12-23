import { describe, expect, it } from 'vitest';
import { ConfigSchema } from '../../types/index.js';
import { resolveReviewer } from './settings.js';

const team = (reviewer: Record<string, unknown> = {}) => ConfigSchema.parse({ version: 1, review: { reviewer } });

describe('the reviewer settings a run uses', () => {
    it('is one judge, until someone asks', () => {
        expect(resolveReviewer(team(), {}, undefined, {})).toMatchObject({ enabled: false, mode: 'single', judges: 2, escalate: 'always', source: { mode: 'team' }, refused: [] });
    });

    it('takes the nearest layer: a flag, then the environment, then the person, then the team', () => {
        const user = { enabled: true, mode: 'full' as const, judges: 3 as const };
        expect(resolveReviewer(team({ mode: 'single' }), {}, user, {})).toMatchObject({ enabled: true, mode: 'full', judges: 3, source: { mode: 'user' } });
        expect(resolveReviewer(team(), {}, user, { RIGOUR_REVIEWER_MODE: 'cross' })).toMatchObject({ mode: 'cross', source: { mode: 'env' } });
        expect(resolveReviewer(team(), { mode: 'single' }, user, { RIGOUR_REVIEWER_MODE: 'full' })).toMatchObject({ mode: 'single', source: { mode: 'flag' } });
    });

    it('keeps the team floor, and says what it refused', () => {
        const floor = team({ mode: 'full', mode_required: true });
        const resolved = resolveReviewer(floor, { mode: 'single' }, { escalate: 'risk' }, {});
        expect(resolved).toMatchObject({ mode: 'full', escalate: 'always', required: { mode: true } });
        expect(resolved.refused).toEqual([
            'mode single (flag) refused: rigour.yml sets review.reviewer.mode_required with mode full',
            'escalate risk (user) refused: rigour.yml requires every review to be full',
        ]);
    });

    it('reports an environment value it does not understand instead of ignoring it quietly', () => {
        expect(resolveReviewer(team(), {}, undefined, { RIGOUR_REVIEWER_MODE: 'triple' }).refused).toEqual([
            'RIGOUR_REVIEWER_MODE=triple ignored: use single, cross or full',
        ]);
    });

    it('under a team floor a person cannot turn reviews off or lower the judges', () => {
        const floor = team({ enabled: true, mode: 'full', judges: 3, mode_required: true });
        const resolved = resolveReviewer(floor, {}, { enabled: false, judges: 2 }, {});
        expect(resolved).toMatchObject({ enabled: true, judges: 3 });
        expect(resolved.refused).toEqual(['reviews off (user) refused: rigour.yml requires the reviewer', 'judges 2 (user) refused: rigour.yml requires 3']);
        expect(resolveReviewer(team({ enabled: true }), {}, { enabled: false, judges: 3 }, {})).toMatchObject({ enabled: false, judges: 3 }); // no floor: your choice
    });

    it('takes the lower daily cap: a person can spend less than the team allows, never more', () => {
        expect(resolveReviewer(team({ max_runs_per_day: 20, max_usd_per_day: 5 }), {}, { max_runs_per_day: 6 }, {})).toMatchObject({ max_runs_per_day: 6, max_usd_per_day: 5, refused: [] });
        const higher = resolveReviewer(team({ max_runs_per_day: 20 }), {}, { max_runs_per_day: 50 }, {});
        expect(higher.max_runs_per_day).toBe(20);
        expect(higher.refused).toEqual(['max_runs_per_day 50 (user) refused: rigour.yml caps it at 20']);
        expect(resolveReviewer(team(), {}, { max_usd_per_day: 2 }, {})).toMatchObject({ max_usd_per_day: 2 }); // no team cap: yours
        expect(resolveReviewer(team(), {}, undefined, {})).toMatchObject({ max_runs_per_day: 40, max_usd_per_day: 10, max_usd_per_review: 2 }); // on by default; a team raises them in rigour.yml
    });
});

