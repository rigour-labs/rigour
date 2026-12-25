/**
 * The repository's own code, in the briefing: a function, hook or class that already does what the agent is about to
 * write, read from the pattern index (`patterns.json`). For a task, by the goal's words against the names in the index;
 * for an edit, by what the edit itself declares against them (the lookup made for that), and the two bodies compared.
 *
 * Local and deterministic: no model, no network. The index is a list made earlier, so every hit is looked up in its
 * file before it is said: a helper since deleted or renamed is never named, one that moved is cited where it is now.
 */
import path from 'path';
import { asItIsNow, calledAs, clip, declaredIn, differsSaid, originalOf, readText, type Original } from '../pattern-index/copies.js';
import { generateEmbedding } from '../pattern-index/embeddings.js';
import { hashContent } from '../pattern-index/indexer-helpers.js';
import { getDefaultIndexPath, indexStamp, readIndex, readKnownCode } from '../pattern-index/index-store.js';
import type { ReadCode } from '../pattern-index/lookup.js';
import { isCalledCode, REUSABLE, reusableEntries } from '../pattern-index/reusable.js';
import type { PatternEntry, PatternIndex } from '../pattern-index/types.js';
import { meaningIsKept, withVectors } from '../pattern-index/vectors.js';
import { isSpecific } from '../review-learning/lessons.js';
import { likelyCode, namesByFile, type Task } from './likely-code.js';
import { mayHold, sharedCount, stems } from './words.js';
import type { BriefingItem } from './briefing.js';

/** The most helpers a task's briefing names: one line, not a catalogue. */
const HELPERS_FOR_GOAL = 3;
/** How alike two bodies are when a name is only similar: the share of token pairs they have in common. */
const ALIKE_BODY = 0.6;
/** Bodies shorter than this (in tokens) are alike by chance. */
const MIN_BODY_TOKENS = 12;
/** Similar names whose bodies are read, at most, per edit. */
const BODIES_READ = 8;
/** A text that may declare a function or a class, in the languages the index reads: checked before the index is read. */
const DECLARES = new RegExp([
    /\b(function|class|def|func|fn|fun|trait|module)\s+[&A-Za-z_(<]/,
    /\b(const|let|var)\s+[A-Za-z_$][\w$]*\s*(:[^=]+)?=\s*(async\b|function\b|[(<]|[A-Za-z_$][\w$]*\s*=>)/,
    // A class's property that holds a function: `private load = async () => {`.
    /^\s*(?:[a-z]+\s+)*[#\w$]+\s*=\s*(?:async\b|\([^()]*\)[^;={}]*=>)/,
    // A method on one line, then the end of one whose parameters fill several.
    /^\s*(?!(?:if|for|while|switch|catch|using|lock|return|else)\b)(?:[\w<>[\],.?]+\s+)*[#\w]+\s*\([^;]*\)[^;(){}]*\{\s*$/,
    /^\s*\}?\)\s*(?::[^;]*)?\{\s*$/,
].map(r => r.source).join('|'), 'm');

/** Whether an edit may declare something worth looking up; when not, the index is never opened. */
export function mayDeclare(written: string): boolean {
    return DECLARES.test(written);
}

/**
 * The goal's vector, for finding code by what it does whatever it is called: only where the on-device model is installed
 * and this index was embedded by it, so nobody else waits for one. Undefined otherwise.
 */
export async function goalMeaning(cwd: string, goal: string | undefined): Promise<number[] | undefined> {
    if (!goal?.trim() || !meaningIsKept(getDefaultIndexPath(cwd))) return undefined;
    const vector = await generateEmbedding(goal.trim().slice(0, 1000));
    return vector.length ? vector : undefined;
}

let lastRead: { file: string; stamp: string; index: PatternIndex | undefined } | undefined;

/** The checkout's pattern index, kept while its files are unchanged (an MCP server lives long); undefined when there is none. */
function currentIndex(cwd: string): PatternIndex | undefined {
    const file = getDefaultIndexPath(cwd);
    const stamp = indexStamp(file);
    if (lastRead?.file !== file || lastRead.stamp !== stamp) {
        const index = readIndex(file);
        lastRead = { file, stamp, index: Array.isArray(index?.patterns) ? index : undefined };
    }
    return lastRead.index;
}

/** For a task: the code its words name, then the code that may do it in other words; an item each, where there is any. */
export function existingCodeForGoal(cwd: string, goal: string, task: Omit<Task, 'goal'> = {}, helpers: string[] = []): BriefingItem[] {
    const index = goal.trim() || helpers.length ? currentIndex(cwd) : undefined;
    if (!index) return [];
    const named = namedCode(cwd, goal, index, new Set(helpers));
    // The vectors stay packed (embeddings.ts): only those of code that can be called are compared.
    const { patterns } = task.meaning ? withVectors(index, getDefaultIndexPath(cwd), true) : index;
    const likely = likelyCode(cwd, patterns, { goal, ...task }).filter(p => !named.some(n => n.name === p.name));
    return [...(named.length ? [namedItem(named)] : []), ...(likely.length ? [likelyItem(likely)] : [])];
}

/** The candidates, by file: names only, since the agent opens what sounds right. */
function likelyItem(likely: PatternEntry[]): BriefingItem {
    return { kind: 'likely', text: `This codebase may have it already. Candidates, by their names only and not checked; open the ones that sound right before writing your own:\n${namesByFile(likely).map(line => `   ${line}`).join('\n')}\n  `, cite: 'the code index', id: `likely:${[...new Set(likely.map(p => p.file))].join(',')}` };
}

function namedItem(found: PatternEntry[]): BriefingItem {
    const list = found.map(f => `${calledAs(f)} in ${f.file}:${f.line}${f.description ? ` ("${clip(f.description, 80)}")` : ''}`).join('; ');
    return { kind: 'code', text: `Already in this codebase; look here before writing your own: ${list}.`, cite: 'the code index, checked just now', id: `code:${found.map(f => `${f.file}#${f.name}`).join(',')}` };
}

/**
 * The code the goal names, at most three. A goal names it when it holds the identifier itself
 * (`formatMoney`), or all the words of its name side by side, in any order and form ("compare prompts",
 * "comparing the prompts"). Words merely scattered over the goal name nothing: with this repository's own commit subjects
 * as goals, two in three of the names those gave were of code the commit never touched, against half of these.
 */
function namedCode(cwd: string, goal: string, index: PatternIndex, helpers: Set<string>): PatternEntry[] {
    const said = goal.split(/[^A-Za-z0-9_$]+/).filter(Boolean).map(word => ({ word, stems: [...stems(word)] }));
    if (!helpers.size && !said.some(w => w.stems.length)) return [];
    const literal = new Set(said.map(w => w.word).filter(isSpecific));
    const hits = reusableEntries(index.patterns)
        .map(p => ({ p, words: stems(p.name) }))
        .filter(({ p, words }) => helpers.has(p.name) || literal.has(p.name) || (words.size >= 2 && sideBySide(said.map(w => w.stems), words)))
        .sort((a, b) => Number(helpers.has(b.p.name)) - Number(helpers.has(a.p.name))
            || Number(literal.has(b.p.name)) - Number(literal.has(a.p.name)) || b.words.size - a.words.size || a.p.name.localeCompare(b.p.name));
    const found: PatternEntry[] = [];
    for (const { p } of hits) {
        const at = asItIsNow(cwd, p, now => now.exported);
        if (at && !found.some(f => f.name === at.name)) found.push(at);
        if (found.length === HELPERS_FOR_GOAL) break;
    }
    return found;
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
 * For an edit: the first thing it declares (and its file does not yet) that the codebase already has. The same code is
 * enough under any name; the same name when it is specific and is no class's method; a similar name, or a plain one,
 * only when the bodies are alike.
 */
export function existingCodeForEdit(cwd: string, file: string, written: string): Reinvention | undefined {
    if (!mayDeclare(written) || !isCalledCode(file)) return undefined;
    const target = path.join(cwd, file);
    const rest = readText(target);
    const own = new Set((rest?.match(/[A-Za-z_$][\w$]*/g)) ?? []);
    const planned = declaredIn(target, written, cwd).filter(p => REUSABLE.has(p.type) && !own.has(p.name));
    const known = planned.length ? readKnownCode(getDefaultIndexPath(cwd)) : undefined;
    if (!known) return undefined;
    for (const plan of planned) {
        const original = plan.shapeHash ? originalOf(cwd, plan, { text: written, rest }, known.withShape(plan.shapeHash), p => p.file !== file) : undefined;
        if (original) return copied(plan, original);
    }
    const lines = written.split('\n');
    for (const plan of planned) {
        const words = stems(plan.name);
        const named = plan.name.toLowerCase();
        const candidates = known.callable(name => name === named || mayHold(name, words)).filter(p => p.file !== file);
        const found = alikeByName(cwd, plan, lines, candidates);
        if (found) return found;
    }
    return undefined;
}

/** The planned function is one the codebase has, word for word or with its variables renamed; or has its words over something else, and is only alike. */
function copied(plan: PatternEntry, { entry: original, renamed, differs }: Original): Reinvention {
    if (differs.length) return looksLike(plan, original, `nearly the same code; ${differsSaid(differs)}`);
    const where = `${original.file}:${original.line}`;
    const how = `${original.name === plan.name ? 'the same name and ' : ''}${renamed ? 'the same code with other variable names' : 'the same code'}`;
    const reach = original.exported ? 'Use that one instead of a second copy' : 'It is not exported: export it, or move it where both can use it, instead of a second copy';
    return {
        planned: plan.name, existing: `${original.name} in ${where}`,
        item: { kind: 'code', text: `\`${plan.name}\` exists already (${how}): ${calledAs(original)} in ${where}. ${reach}; if you are moving it, take it out there.`, cite: 'the code index, checked just now', id: `code:${original.file}#${original.name}` },
    };
}

/** The code whose name is the plan's or shares half its words, nearest first: as many as have their bodies read. */
function nearByName(plan: PatternEntry, candidates: ReadCode[]): Array<{ p: ReadCode; same: boolean }> {
    const words = stems(plan.name);
    return candidates.flatMap(p => {
        const same = p.name.toLowerCase() === plan.name.toLowerCase();
        const theirs = same ? words : stems(p.name);
        const overlap = same ? 1 : sharedCount(words, theirs) / Math.max(words.size, theirs.size, 1);
        return same || overlap >= 0.5 ? [{ p, same, overlap }] : [];
    }).sort((a, b) => Number(b.same) - Number(a.same) || b.overlap - a.overlap).slice(0, BODIES_READ);
}

function alikeByName(cwd: string, plan: PatternEntry, lines: string[], candidates: ReadCode[]): Reinvention | undefined {
    const body = tokens(lines.slice(plan.line - 1, plan.endLine).join('\n'), plan.name);
    let best: { p: ReadCode; same: boolean; alike: number } | undefined;
    for (const { p, same } of nearByName(plan, candidates)) {
        const source = sourceOf(cwd, p);
        if (source === undefined) continue;
        const alike = likeness(body, tokens(source, p.name));
        // Two classes with a method of one name are how interfaces work: only the code says one is the other's copy.
        const named = same && isSpecific(p.name) && p.type !== 'method' && plan.type !== 'method';
        if (!named && alike < ALIKE_BODY) continue;
        if (!best || Number(same) + alike > Number(best.same) + best.alike) best = { p, same, alike };
    }
    const at = best && callableNow(cwd, best.p);
    if (!best || !at) return undefined;
    const { same, alike } = best;
    return looksLike(plan, at, alike >= ALIKE_BODY ? `${same ? 'the same name and ' : ''}nearly the same code` : 'the same name');
}

function looksLike(plan: PatternEntry, at: PatternEntry, how: string): Reinvention {
    const where = `${at.file}:${at.line}`;
    return {
        planned: plan.name, existing: `${at.name} in ${where}`,
        item: { kind: 'code', text: `\`${plan.name}\` looks like it exists already (${how}): ${calledAs(at)} in ${where}. Reuse it if it does what you need, instead of a second one.`, cite: 'the code index, checked just now', id: `code:${at.file}#${at.name}` },
    };
}

const callableNow = (cwd: string, p: ReadCode) => asItIsNow(cwd, p, now => now.exported);

/** The lines of code that can be called, as its file stands; undefined when it no longer can. What a file declares is only read again when its text is not the one the index read. */
function sourceOf(cwd: string, p: ReadCode): string | undefined {
    const text = readText(path.join(cwd, p.file));
    if (text === undefined) return undefined;
    const at = p.fileHash === hashContent(text) ? p : callableNow(cwd, p);
    return at && text.split('\n').slice(at.line - 1, at.endLine).join('\n');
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
