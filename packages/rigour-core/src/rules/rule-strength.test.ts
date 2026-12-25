import { describe, expect, it } from 'vitest';
import { isOrder } from './rule-strength.js';

describe('isOrder', () => {
    it.each([
        'Every job in `src/jobs/` must take `withLock()` before its first read.',
        'Never push with `--no-verify`.',
        '**Migrations are append-only.** Add new files under `migrations/`; never edit applied ones.',
        'When importing from `@calcom/features` into `apps/api/v2`, **do not import directly**.',
        'Use `pnpm`, never npm.',
        'Put permission checks in `page.tsx`, never in `layout.tsx`',
        'Barrel imports are not allowed.',
        '**Never** `vi.mock` our own data hooks.',
        'All Python code MUST include type hints and return types.',
        "Don't extend `EditorManager` for managers with no teardown.",
        'Please do not add a header.',
        'What the tool shows: all errors must be fixed, and warnings reviewed.',
        'What the report lists: issues that must be fixed, and you must log each exception.',
        'The report lists issues that must be fixed before merging.',
        'What the report shows: issues that must be fixed, then warnings. Never skip the audit.',
    ])('an order: %s', text => expect(isOrder(text)).toBe(true));

    it.each([
        // "every" and "only" say how much; on their own they are advice.
        'Every outbound send goes through `deliverOrder()`.',
        'A `rigour.yml` setting exists only if code reads it.',
        // "required" describes a setting as often as it orders.
        '`DATABASE_URL` (Postgres) is required to boot.',
        'No build step is required for the docs.',
        // What something does, not what to do.
        '**No stale closures** - Always operates on the latest state value',
        '**Incorrect: always runs the expensive comparison**',
        'The cache never expires, so a restart is needed.',
        'It returns null and never throws.',
        "Don't worry about formatting: the hook does it.",
        // The words of an order inside code or quotes are what the rule talks about.
        'Prefer `must-revalidate` over `no-store` for assets.',
        'Avoid "never" in user-facing copy.',
        'Prefer `fetchWithTimeout` over a bare call.',
        'A must-fix item names its file.',
        "What the gate refuses, through git or in the agent: the review's findings that must be fixed, the branch checks, and the project's own tools.",
        'What this report displays: the items which must be reviewed, grouped by team.',
    ])('not an order: %s', text => expect(isOrder(text)).toBe(false));
});
