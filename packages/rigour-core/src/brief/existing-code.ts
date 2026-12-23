/**
 * The repository's own code, in the briefing: a function, hook or class that already does what the agent is about to
 * write, read from the pattern index (`patterns.json`). For a task, by the goal's words against the names in the index;
 * for an edit, by what the edit itself declares against them, and the two bodies compared.
 *
 * Local and deterministic: no model, no network. The index is a list made earlier, so every hit is looked up in its
 * file before it is said: a helper since deleted or renamed is never named, one that moved is cited where it is now.
 */
import fs from 'fs';
import path from 'path';
import { getDefaultIndexPath, patternsOf } from '../pattern-index/indexer.js';
import type { PatternEntry, PatternIndex, PatternType } from '../pattern-index/types.js';
import { isSpecific } from '../review-learning/lessons.js';
import { sharedCount, stems } from './words.js';
import type { BriefingItem } from './briefing.js';

/** What can be reused by calling it. Types, constants and routes are named alike in many places without being the same thing. */
const REUSABLE = new Set<PatternType>(['function', 'hook', 'component', 'class', 'middleware', 'handler', 'factory', 'store', 'decorator']);
/** A name declared in more places than this is a convention here (`run`, `GET`, `loader`), not a helper to reuse. */
const MOST_HOMES = 2;
/** The most helpers a task's briefing names: one line, not a catalogue. */
const HELPERS_FOR_GOAL = 3;
/** How alike two bodies are when a name is only similar: the share of token pairs they have in common. */
const ALIKE_BODY = 0.6;
/** Bodies shorter than this (in tokens) are alike by chance. */
const MIN_BODY_TOKENS = 12;
/** Similar names whose bodies are read, at most, per edit. */
const BODIES_READ = 8;
const TEST_PATH = /(^|[/._-])(test|tests|spec|specs|__tests__|__mocks__|fixtures?|test-support)([/._-]|$)/i;
/** A text that may declare a function or a class, in the languages the index reads: checked before the index is read. */
const DECLARES = /\b(function|class|def|func|fn)\s+[A-Za-z_(]|\b(const|let|var)\s+[A-Za-z_$][\w$]*\s*(:[^=]+)?=\s*(async\b|function\b|[(<]|[A-Za-z_$][\w$]*\s*=>)/;

/** Whether an edit may declare something worth looking up; when not, the index is never opened. */
export function mayDeclare(written: string): boolean {
    return DECLARES.test(written);
}

let lastRead: { file: string; stamp: string; index: PatternIndex | undefined } | undefined;

/** The checkout's pattern index, kept while its file is unchanged (an MCP server lives long); undefined when there is none. */
function readIndex(cwd: string): PatternIndex | undefined {
    const file = getDefaultIndexPath(cwd);
    try {
        const stat = fs.statSync(file);
        const stamp = `${stat.mtimeMs}:${stat.size}`;
        if (lastRead?.file === file && lastRead.stamp === stamp) return lastRead.index;
        // Without its vectors, which no name is compared by: on an embedded index they are nine tenths of the file.
        const index = JSON.parse(fs.readFileSync(file, 'utf8').replace(/"embedding":\s*\[[^\]]*\]/g, '"embedding": null')) as PatternIndex;
        lastRead = { file, stamp, index: Array.isArray(index?.patterns) ? index : undefined };
        return lastRead.index;
    } catch {
        return undefined;
    }
}

/** An entry's file as the briefing says it: an index written on Windows by an earlier version holds backslashes. */
const slashed = (file: string) => file.split(path.sep).join('/');

/** The index's reusable code by name: callable from elsewhere, not a test's, and not a name half the repository declares. */
function reusable(index: PatternIndex): PatternEntry[] {
    const homes = new Map<string, Set<string>>();
    const found: PatternEntry[] = [];
    for (const p of index.patterns) {
        if (!p.exported || !REUSABLE.has(p.type) || TEST_PATH.test(p.file)) continue;
        const name = p.name.toLowerCase();
        const files = homes.get(name) ?? new Set();
        homes.set(name, files.add(p.file));
        found.push(p);
    }
    return found.filter(p => homes.get(p.name.toLowerCase())!.size <= MOST_HOMES);
}

/**
 * For a task: the code the goal names, at most three, in one item. A goal names it when it holds the identifier itself
 * (`formatMoney`), or all the words of its name side by side, in any order and form ("compare prompts",
 * "comparing the prompts"). Words merely scattered over the goal name nothing: with this repository's own commit subjects
 * as goals, two in three of the names those gave were of code the commit never touched, against half of these.
 */
export function existingCodeForGoal(cwd: string, goal: string): BriefingItem | undefined {
    const said = goal.split(/[^A-Za-z0-9_$]+/).filter(Boolean).map(word => ({ word, stems: [...stems(word)] }));
    if (!said.some(w => w.stems.length)) return undefined;
    const index = readIndex(cwd);
    if (!index) return undefined;
    const literal = new Set(said.map(w => w.word).filter(isSpecific));
    const hits = reusable(index)
        .map(p => ({ p, words: stems(p.name) }))
        .filter(({ p, words }) => literal.has(p.name) || (words.size >= 2 && sideBySide(said.map(w => w.stems), words)))
        .sort((a, b) => Number(literal.has(b.p.name)) - Number(literal.has(a.p.name)) || b.words.size - a.words.size || a.p.name.localeCompare(b.p.name));
    const found: Located[] = [];
    for (const { p } of hits) {
        const at = locate(cwd, p);
        if (at && !found.some(f => f.p.name === at.p.name)) found.push(at);
        if (found.length === HELPERS_FOR_GOAL) break;
    }
    if (!found.length) return undefined;
    const list = found.map(f => `${called(f.p)} in ${f.file}:${f.line}${f.p.description ? ` ("${clip(f.p.description, 80)}")` : ''}`).join('; ');
    return { kind: 'code', text: `Already in this codebase; look here before writing your own: ${list}.`, cite: 'the code index, checked just now', id: `code:${found.map(f => `${f.file}#${f.p.name}`).join(',')}` };
}

/**
 * Whether the goal holds every one of `words` in a run no longer than they are plus one word between them, and in more
 * than one word of the goal ("GitHub" alone does not name a class `GitHub`).
 */
function sideBySide(said: string[][], words: Set<string>): boolean {
    for (let start = 0; start < said.length; start++) {
        if (!said[start].some(s => words.has(s))) continue;
        const need = new Set(words);
        for (let i = start; i < said.length && i <= start + words.size; i++) {
            for (const s of said[i]) need.delete(s);
            if (!need.size) return i > start;
        }
    }
    return false;
}

/** What an edit is about to declare that exists already: the item, and what was planned and what was found, for the record. */
export interface Reinvention {
    item: BriefingItem;
    planned: string;
    existing: string;
}

/**
 * For an edit: the first thing it declares (and its file does not yet) that the codebase already has. The same name
 * exported elsewhere is enough when the name is specific; a similar name, or a plain one, only when the bodies are alike.
 */
export function existingCodeForEdit(cwd: string, file: string, written: string): Reinvention | undefined {
    if (!mayDeclare(written) || TEST_PATH.test(file)) return undefined;
    const index = readIndex(cwd);
    if (!index) return undefined;
    const target = path.join(cwd, file);
    const own = new Set((onDisk(target)?.match(/[A-Za-z_$][\w$]*/g)) ?? []);
    const lines = written.split('\n');
    const planned = patternsOf(target, written, cwd).filter(p => REUSABLE.has(p.type) && !own.has(p.name));
    if (!planned.length) return undefined;
    const candidates = reusable(index).filter(p => slashed(p.file) !== file);
    for (const plan of planned) {
        const body = tokens(lines.slice(plan.line - 1, plan.endLine).join('\n'), plan.name);
        const words = stems(plan.name);
        const near = candidates.flatMap(p => {
            const same = p.name.toLowerCase() === plan.name.toLowerCase();
            const theirs = same ? words : stems(p.name);
            const overlap = same ? 1 : sharedCount(words, theirs) / Math.max(words.size, theirs.size, 1);
            return same || overlap >= 0.5 ? [{ p, same, overlap }] : [];
        }).sort((a, b) => Number(b.same) - Number(a.same) || b.overlap - a.overlap).slice(0, BODIES_READ);
        let best: { at: Located; same: boolean; alike: number } | undefined;
        for (const { p, same } of near) {
            const at = locate(cwd, p);
            if (!at) continue;
            const alike = likeness(body, tokens(at.source, p.name));
            if (!(same && isSpecific(p.name)) && alike < ALIKE_BODY) continue;
            if (!best || Number(same) + alike > Number(best.same) + best.alike) best = { at, same, alike };
        }
        if (!best) continue;
        const { at, same, alike } = best;
        const where = `${at.file}:${at.line}`;
        const how = alike >= ALIKE_BODY ? `${same ? 'the same name and ' : ''}nearly the same code` : 'the same name';
        return {
            planned: plan.name, existing: `${at.p.name} in ${where}`,
            item: { kind: 'code', text: `\`${plan.name}\` looks like it exists already (${how}): ${called(at.p)} in ${where}. Reuse it if it does what you need, instead of a second one.`, cite: 'the code index, checked just now', id: `code:${at.file}#${at.p.name}` },
        };
    }
    return undefined;
}

interface Located { p: PatternEntry; file: string; line: number; source: string }

/** Where a pattern is in its file as it stands now, and its source; undefined when the file no longer declares it. */
function locate(cwd: string, p: PatternEntry): Located | undefined {
    const file = slashed(p.file);
    const text = onDisk(path.join(cwd, file));
    if (text === undefined || !text.includes(p.name)) return undefined;
    const now = patternsOf(path.join(cwd, file), text, cwd).filter(q => q.name === p.name && q.exported)
        .sort((a, b) => Math.abs(a.line - p.line) - Math.abs(b.line - p.line))[0];
    return now ? { p: now, file, line: now.line, source: text.split('\n').slice(now.line - 1, now.endLine).join('\n') } : undefined;
}

function onDisk(file: string): string | undefined {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
}

/** How a pattern is called: `formatMoney(cents: number): string`, a signature that already says its name as it is. */
function called(p: PatternEntry): string {
    const signature = p.signature.replace(/\s+/g, ' ').trim();
    return `\`${clip(signature.includes(p.name) ? signature : `${p.name}${signature}`, 100)}\``;
}

function clip(text: string, max: number): string {
    const plain = text.replace(/\s+/g, ' ').trim();
    return plain.length <= max ? plain : `${plain.slice(0, max - 1).trimEnd()}…`;
}

/** A body's tokens without comments, and without its own name, so a copy under another name reads the same. */
function tokens(source: string, name: string): string[] {
    return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|^\s*#[^\n]*/gm, ' ').match(/[A-Za-z_$][\w$]*|\d+|[^\s\w]/g)?.filter(t => t !== name && t !== 'export') ?? [];
}

/** The share of neighbouring token pairs two bodies have in common, 0 to 1; 0 for bodies too short to tell. */
function likeness(a: string[], b: string[]): number {
    if (a.length < MIN_BODY_TOKENS || b.length < MIN_BODY_TOKENS) return 0;
    const pairs = (t: string[]) => t.slice(1).map((x, i) => `${t[i]} ${x}`);
    const left = new Map<string, number>();
    for (const p of pairs(a)) left.set(p, (left.get(p) ?? 0) + 1);
    let common = 0;
    for (const p of pairs(b)) {
        const n = left.get(p) ?? 0;
        if (n > 0) { common++; left.set(p, n - 1); }
    }
    return (2 * common) / (a.length + b.length - 2);
}
