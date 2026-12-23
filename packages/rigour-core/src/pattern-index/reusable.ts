/**
 * Which entries of the index are worth naming to someone about to write code: what can be called from elsewhere and is
 * known by its name. A class's `render`, `handle` or `toString` is not: a hundred classes have one, each its own.
 */
import { isSpecific } from '../review-learning/lessons.js';
import type { PatternEntry, PatternType } from './types.js';

/** What can be reused by calling it. Types, constants and routes are named alike in many places without being the same thing. */
export const REUSABLE = new Set<PatternType>(['function', 'method', 'hook', 'component', 'class', 'middleware', 'handler', 'factory', 'store', 'decorator']);
/** A name declared in more places than this is a convention here (`run`, `GET`, `loader`), not a helper to reuse. */
const MOST_HOMES = 2;
/** Code nobody calls from the product: tests and their helpers, and the examples and starters a repository ships. */
const NOT_CALLED = /(^|[/._-])(test|tests|spec|specs|testing|__tests__|__mocks__|__fixtures__|fixtures?|test-support)([/._-]|$)|(^|\/)(examples?|docs?|docs_src|playgrounds?|samples?|demos?|templates?|template-[^/]*)\//i;

export function isCalledCode(file: string): boolean {
    return !NOT_CALLED.test(file);
}

/** The reusable code by name: callable from elsewhere, not a test's or an example's, and not a name half the repository declares. */
export function reusableEntries(patterns: PatternEntry[]): PatternEntry[] {
    const homes = new Map<string, Set<string>>();
    const found: PatternEntry[] = [];
    for (const p of patterns) {
        if (!p.exported || !REUSABLE.has(p.type) || !isCalledCode(p.file) || (p.type === 'method' && !isSpecific(p.name))) continue;
        const name = p.name.toLowerCase();
        const files = homes.get(name) ?? new Set();
        homes.set(name, files.add(p.file));
        found.push(p);
    }
    return found.filter(p => homes.get(p.name.toLowerCase())!.size <= MOST_HOMES);
}

/**
 * The entries a search by name or meaning looks through: everything the product's code declares, but of methods only
 * the reusable ones. The rest would crowd out what a search is for, and each vector costs time and a line of the file.
 */
export function searchable(patterns: PatternEntry[]): PatternEntry[] {
    const methods = new Set(reusableEntries(patterns).filter(p => p.type === 'method'));
    return patterns.filter(p => (p.type === 'method' ? methods.has(p) : isCalledCode(p.file)));
}
