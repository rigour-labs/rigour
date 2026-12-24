/**
 * The places where a change makes the code do something it did not do before, read from the code alone: a condition or
 * an early return added to a function that exists, a limit, a default, a timeout, a flag, a public function. The
 * agent lists what it added; these are the lines its list has to account for. Conservative on purpose: code that moved
 * or was renamed is not new, a new function is one behaviour whatever is inside it, and a constant counts with the
 * condition that uses it. What acts without any of these, a lock or a retry, is in new-construct.ts. JavaScript,
 * TypeScript and Python are read; other languages are not.
 */
import fs from 'fs';
import path from 'path';
import { pythonSignals } from './new-behaviour-python.js';
import { scriptSignals } from './new-behaviour-script.js';
import type { ConstructKind } from './new-construct.js';
import { isNewPackage, packagesIn } from './new-package.js';
import type { PlanDiff } from './plan-diff.js';
import { followsCode } from './plan-guard.js';

export type SignalKind = 'condition' | 'early return' | 'limit' | 'default' | 'flag' | 'filter' | 'public function' | ConstructKind;

export interface Signal {
    file: string;
    line: number;
    /** The line, as it is in the file. */
    code: string;
    kind: SignalKind;
    /** The function it is in, when that existed before: then it changes what already worked. */
    within?: string;
    /** Other added lines that are part of it: a constant it uses, what is inside its block. */
    also: string[];
    /** What it is called in the code: the variable that holds a lock, the package an import brings in. */
    names?: string[];
}

/** One found place before it is folded, with the last line of the block it opens. */
export interface Found { line: number; last: number; kind: SignalKind; within?: string; names?: string[] }

export interface FileChange {
    lines: string[];
    added: Set<number>;
    /** Whether exactly this was taken out by the same change: it moved. */
    took: (text: string) => boolean;
    /** Whether a line the change took out, in any file, has this. */
    had: (pattern: RegExp) => boolean;
    /** Whether a condition it took out had this part. */
    tested: (part: string) => boolean;
    /** Whether a line is one the change took out under other names, which the file no longer has. */
    renamed: (line: number) => boolean;
}

const SCRIPT = /\.[cm]?[jt]sx?$/;
const NOT_PRODUCT = /\.d\.[cm]?ts$|(^|\/)[^/]+\.config\.[cm]?[jt]s$|\.stories\.[jt]sx?$|(^|\/)(?:migrations?|benchmarks?|examples?|docs?|fixtures?|dist|build|out|vendor|[\w-]+-dist)\//;

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim();
/** Two ways to write one check read the same: `x.length === 0` and `!x.length`, `n > 0` and `n`. */
const even = (text: string): string => flat(text).replace(/([\w$.\])]+) ?===? ?0\b/g, '!$1').replace(/ ?(?:>|!==?) ?0\b/g, '');
const KEYWORDS = new Set(['if', 'else', 'elif', 'return', 'throw', 'raise', 'continue', 'break', 'case', 'for', 'while', 'in', 'of', 'not', 'and', 'or', 'is', 'null', 'None', 'undefined', 'true', 'false', 'True', 'False', 'typeof', 'await', 'new', 'const', 'let', 'export', 'def', 'async', 'function']);
const WORD = /[A-Za-z_$][\w$]*/g;
/** Code with its names taken out, so the same line under other names reads the same. */
const shapeOf = (text: string): string => text.trim().replace(WORD, word => (KEYWORDS.has(word) ? word : '_')).replace(/\s+/g, ' ');

export function newBehaviour(top: string, diff: PlanDiff): Signal[] {
    const removed = Object.values(diff.removed).flat();
    const everywhere = flat(removed.join('\n'));
    const byFile = Map.groupBy(diff.added, at => at.file);
    return [...byFile].flatMap(([file, added]) => {
        const read = SCRIPT.test(file) ? scriptSignals : file.endsWith('.py') ? pythonSignals : undefined;
        if (!read || NOT_PRODUCT.test(file) || followsCode(top, file)) return [];
        let text: string;
        try {
            text = fs.readFileSync(path.join(top, file), 'utf8');
        } catch {
            return []; // taken out since
        }
        const lines = text.split(/\r?\n/);
        const tests = even((diff.removed[file] ?? []).filter(before => /\bif\b|&&|\|\|/.test(before)).join('\n'));
        const change: FileChange = { lines, added: new Set(added.map(at => at.line)), took: code => everywhere.includes(flat(code)) || (code.startsWith('if (') && tests.includes(even(code))), had: pattern => removed.some(before => pattern.test(before)), tested: part => tests.includes(even(part)), renamed: renames(lines, text, diff.removed[file] ?? []) };
        const packages = packagesIn(change, file).filter(at => isNewPackage(top, diff.base, file, at.names![0]));
        return oneForNewFile(change, fold(file, change, [...read(change, file), ...packages]));
    });
}

const DECLARES = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|def|class|const|let)\b/;
const withoutStrings = (text: string): string => text.replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1/g, "''");

/** Whether a line is a removed one with other names: the same shape, and each name it lost is gone from the file. */
function renames(lines: string[], text: string, removed: string[]): (line: number) => boolean {
    const code = withoutStrings(text);
    const shapes = Map.groupBy(removed.map(withoutStrings).filter(before => before.trim()), shapeOf);
    const present = new Set(code.match(WORD));
    return line => {
        const now = withoutStrings(lines[line - 1] ?? '');
        const words = new Set(now.match(WORD));
        // A function's old name can still be the name of something else, as long as nothing declares or calls it.
        const gone = (word: string) => !present.has(word) || (DECLARES.test(now) && !new RegExp(`(?<![.\\w$])${word.replace(/\$/g, '\\$')}\\s*[(=]`).test(code));
        return (shapes.get(shapeOf(now)) ?? []).some(before => (before.match(WORD) ?? []).every(word => words.has(word) || gone(word)));
    };
}

/** A file the change made is one behaviour, named by its first: the plan's reader approved the file, not each function. */
function oneForNewFile(change: FileChange, signals: Signal[]): Signal[] {
    const isNew = change.lines.every((text, i) => !text.trim() || change.added.has(i + 1));
    const first = signals.find(s => s.kind === 'public function') ?? signals[0];
    return isNew && signals.length > 1 ? [{ ...first, also: signals.flatMap(s => (s === first ? s.also : [s.code, ...s.also])) }] : signals;
}

/** One entry per behaviour: what is inside a found block, and a constant a condition uses, belong to it. */
function fold(file: string, change: FileChange, found: Found[]): Signal[] {
    const ordered = [...found].sort((a, b) => a.line - b.line || b.last - a.last);
    const signals: Array<Signal & { last: number }> = [];
    const code = (line: number) => (change.lines[line - 1] ?? '').trim();
    for (const at of ordered) {
        const outer = signals.find(s => at.line >= s.line && at.line <= s.last);
        if (outer) outer.also.push(code(at.line));
        else signals.push({ file, line: at.line, last: at.last, code: code(at.line), kind: at.kind, also: [], ...(at.within ? { within: at.within } : {}), ...(at.names ? { names: at.names } : {}) });
    }
    const kept = signals.filter(signal => {
        const name = signal.kind === 'limit' ? /\b([A-Za-z_$][\w$]*)\s*[:=]/.exec(signal.code)?.[1] : HELD.has(signal.kind) ? signal.names?.[0] : undefined;
        const uses = (other: Signal) => (signal.kind === 'limit' ? other.kind !== 'limit' : DECIDES.has(other.kind));
        const user = name ? signals.find(s => s !== signal && uses(s) && wordIn(name).test([s.code, ...s.also, ...change.lines.slice(s.line - 1, s.last)].join('\n'))) : undefined;
        user?.also.push(signal.code);
        return !user;
    });
    // A lock is listed by the line that takes it as well as by the one that makes it.
    const used = (signal: Signal) => (signal.kind === 'new dependency' ? [] : (signal.names ?? []).flatMap(name => [...change.added].filter(line => line !== signal.line && wordIn(name).test(change.lines[line - 1])).map(code)));
    return kept.map(({ last: _last, ...signal }) => ({ ...signal, also: [...signal.also, ...used(signal)] }));
}

const wordIn = (name: string): RegExp => new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`);
/** State is part of the condition that looks at it, as a constant is. */
const HELD = new Set<SignalKind>(['shared state', 'cache']);
const DECIDES = new Set<SignalKind>(['condition', 'early return', 'filter', 'retry']);

/** Where it is and what, as a person and an agent read it: `src/job.py:3 lock in run`. */
export const signalPlace = (s: Signal): string => `${s.file}:${s.line} ${s.kind}${s.kind === 'new dependency' ? ` on ${s.names?.[0]}` : ''}${s.within ? ` in ${s.within}` : ''}`;

const sameCode = (a: string, b: string): boolean => {
    const [x, y] = [flat(a), flat(b)];
    return x === y || (Math.min(x.length, y.length) >= 6 && (x.includes(y) || y.includes(x)));
};

/** The new behaviour no listed one accounts for. */
export function unlisted(signals: Signal[], listed: Array<{ where: Array<{ file: string; code: string }> }>): Signal[] {
    const where = listed.flatMap(b => b.where);
    return signals.filter(signal => !where.some(at => at.file === signal.file && [signal.code, ...signal.also].some(code => sameCode(code, at.code))));
}
