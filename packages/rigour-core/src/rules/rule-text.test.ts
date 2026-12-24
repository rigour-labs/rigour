import { describe, expect, it } from 'vitest';
import { reword } from './rule-text.js';

const NEW = 'Every job in `src/jobs/` must take `withLock()` before its first read.';
/** The file with one rule reworded; `null` when the rule is not there. */
const after = (text: string, old: string, next = NEW, line?: number, file = 'AGENTS.md') => reword(file, text, old, next, line)?.text ?? null;

describe('one rule reworded in its file', () => {
    it('changes its words and nothing around them: the marker, the indentation, what follows', () => {
        const file = '# Rules\n\n1. Jobs must be safe to run twice.\n2. Never push to a customer.\n\nJobs are fun.\n';
        expect(after(file, 'Jobs must be safe to run twice.')).toBe(`# Rules\n\n1. ${NEW}\n2. Never push to a customer.\n\nJobs are fun.\n`);
        expect(after('* [ ] Jobs must be safe to run twice, always.', 'Jobs must be safe to run twice, always.')).toBe(`* [ ] ${NEW}`);
    });

    it('wraps where the rule was wrapped, as wide and as far in, and never inside backticks', () => {
        const file = '- Jobs must be safe to run\n  twice, whoever runs them.\n- Never push to a customer.\n';
        expect(after(file, 'Jobs must be safe to run twice, whoever runs them.', 'Every job in `src/jobs/` must run `pnpm safe twice` before - and after - it reads.'))
            .toBe('- Every job in `src/jobs/`\n  must run\n  `pnpm safe twice` before -\n  and after - it reads.\n- Never push to a customer.\n');
    });

    it('keeps Windows line endings, and a file that ends without one', () => {
        expect(after('# R\r\n\r\n- Jobs must be safe\r\n  to run twice.\r\n- Never push to a customer.', 'Jobs must be safe to run twice.', 'Every job in `src/jobs/` must run twice.'))
            .toBe('# R\r\n\r\n- Every job in\r\n  `src/jobs/` must\r\n  run twice.\r\n- Never push to a customer.');
    });

    it('leaves what hangs under the rule: nested points, an example, its reason', () => {
        const below = '\n  - nightly ones too\n\n**Why:** one ran twice in May.\n\n- Never push to a customer.\n';
        expect(after(`- Jobs must be safe to run twice:${below}`, 'Jobs must be safe to run twice:', 'Every job in `src/jobs/` must be safe to run twice:')).toBe(`- Every job in \`src/jobs/\` must be safe to run twice:${below}`);
        const fenced = '- Jobs must be safe to run twice, all of them.\n  ```ts\n  - not a rule\n  ```\n';
        expect(after(fenced, 'Jobs must be safe to run twice, all of them.')).toBe(fenced.replace('Jobs must be safe to run twice, all of them.', NEW));
        expect(after('<important>\nJobs must be safe to run twice, always.\n</important>\n', 'Jobs must be safe to run twice, always.')).toBe(`<important>\n${NEW}\n</important>\n`);
    });

    it('finds the rule by its words when lines moved, and of two the same the one that was meant', () => {
        const twice = '## A\n- Jobs must be safe to run twice, always.\n## B\n- Jobs must be safe to run twice, always.\n';
        const words = 'Jobs must be safe to run twice, always.';
        expect(after(twice, words, NEW, 4)).toBe(`## A\n- ${words}\n## B\n- ${NEW}\n`);
        expect(after(twice, words, NEW, 3)).toBeNull();
        expect(after(`# Moved\n\n\n- ${words}\n`, words, NEW, 1)).toBe(`# Moved\n\n\n- ${NEW}\n`);
        expect(after('- Jobs must be safe to run once, always.\n', words)).toBeNull();
    });

    it('keeps a Cursor rule file\'s settings', () => {
        const head = '---\nglobs: src/**\n---\n';
        expect(after(`${head}Jobs must be safe to run twice, always.\n`, 'Jobs must be safe to run twice, always.', NEW, 4, '.cursor/rules/jobs.mdc')).toBe(`${head}${NEW}\n`);
    });

    it('refuses words that would be more than that one rule', () => {
        const file = '# Rules\n\nJobs must be safe to run twice, always.\n';
        for (const next of ['# Jobs must be safe', '- Never read `src/jobs/` twice.', '> Never read `src/jobs/` twice.', '```']) expect(() => after(file, 'Jobs must be safe to run twice, always.', next), next).toThrow(/would not read as this one rule/);
    });
});
