import { describe, expect, it } from 'vitest';
import { habitsFor } from './habits-for.js';
import type { Habit } from './types.js';

const habit = (about: string, scope: string): Habit => ({ key: `code:${about}@${scope}`, about, scope, text: about, question: '', source: 'code', evidence: { follows: 20, of: 20, examples: [], exceptions: [] } });
const root = habit('file-name', '**/*.{ts,tsx}');
const ui = habit('file-name', 'packages/ui/**/*.{ts,tsx}');
const errors = habit('errors', 'packages/ui/src/api/**/*.ts');
const tests = habit('tests', '**/*.py');

describe('the habits for the files at hand', () => {
    it('gives those whose scope takes the files in, the narrowest place first', () => {
        expect(habitsFor([root, tests, errors], ['packages/ui/src/api/load.ts'])).toEqual([errors, root]);
        expect(habitsFor([root, tests, errors], ['README.md'])).toEqual([]);
        expect(habitsFor([errors], ['packages\\ui\\src\\api\\load.ts'])).toEqual([errors]);
    });

    it('of two about one thing, tells a file the one for its own place', () => {
        expect(habitsFor([root, ui], ['packages/ui/a.ts'])).toEqual([ui]);
        expect(habitsFor([root, ui], ['apps/web/a.ts'])).toEqual([root]);
        expect(habitsFor([root, ui], ['apps/web/a.ts', 'packages/ui/a.ts'])).toEqual([ui, root]);
    });

    it('tells no module to import itself, nor a family of them', () => {
        const own = { ...root, home: 'packages/lib/logger.ts' };
        const family = { ...ui, home: 'packages/ui/components' };
        expect(habitsFor([own], ['packages/lib/logger.ts'])).toEqual([]);
        expect(habitsFor([own], ['packages/lib/logger.ts', 'packages/lib/load.ts'])).toEqual([own]);
        expect(habitsFor([family], ['packages/ui/components/dialog.tsx'])).toEqual([]);
        expect(habitsFor([family], ['packages/ui/pages/home.tsx'])).toEqual([family]);
    });

    it('is capped, and the same whatever order the habits come in', () => {
        const all = Array.from({ length: 9 }, (_, i) => habit(`h${i}`, '**/*.ts'));
        expect(habitsFor(all, ['a.ts'])).toHaveLength(5);
        expect(habitsFor([...all].reverse(), ['a.ts'], 3)).toEqual(all.slice(0, 3));
    });
});
