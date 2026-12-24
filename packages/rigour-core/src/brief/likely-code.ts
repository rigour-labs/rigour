/**
 * Code that may already do what a task asks, when the task says it in other words than the code does. Names are all this
 * has to go on, so it decides nothing: it gives the agent a short list of candidates, by file, to look at and judge.
 * With the optional on-device model the candidates are found by meaning (`meaning`, the task's vector); their words
 * fill what room is left, and are all there is without it. No list when nothing stands out: silence beats a guess.
 */
import path from 'path';
import { readText } from '../pattern-index/copies.js';
import { cosineSimilarity, unpackVector } from '../pattern-index/embeddings.js';
import { SEMANTIC_MATCH_FLOOR } from '../pattern-index/matcher.js';
import { callableEntries } from '../pattern-index/reusable.js';
import type { PatternEntry } from '../pattern-index/types.js';
import { alsoSaid, KEPT } from './synonyms.js';
import { stems } from './words.js';

/** The most candidates, and the most files they are listed under: 300 tokens or so. */
const MOST_NAMES = 32;
const MOST_FILES = 8;
/** The most of one file or class: its other methods are seen once it is open. */
const MOST_OF_FILE = 6;
/** The most places one name is listed in: a third says it is a convention, not a third helper. */
const MOST_HOMES = 2;
/** The most words of a task that are read: a long prompt says what it is about first. */
const MOST_WORDS = 30;
/** What a word counts where it is found: in the name itself, or in what is said about the code (its comment, its file). */
const IN_NAME = 1;
const AROUND = 0.5;
/** What another word for the same idea counts, against the word itself. */
const OTHER_WORD = 0.6;
/** What a word of the code counts when a second word of the task leads to it. */
const AGAIN = 0.5;
/** How far down from the best a candidate may be; and what the best must score, against one word never seen here, to be worth a line at all. */
const NEAR_BEST = 0.4;
const STANDS_OUT = 0.62;
/**
 * By meaning, one that reaches the floor makes a list worth giving; this much puts others on it. The right one is often
 * the second or third (chosen on `chosenOn` in scripts/eval/reworded-tasks.json: 11 of its 15 tasks instead of 8, and no list more).
 */
const ON_THE_LIST = 0.2;
/** How rare a word must be, against one never seen here, for it alone to name a function. */
const TELLING = 0.75;
/** How much of its score a name may lose for the words in it the task never said. */
const IN_PART = 0.5;

export interface Task {
    goal: string;
    /** The files it names: code beside them is likelier. */
    files?: string[];
    /** The goal's vector, when the on-device model made one (pattern-index/embeddings.ts). */
    meaning?: number[];
}

interface Words { name: Set<string>; around: Set<string> }

/** The likeliest existing code for a task, likeliest first; empty when nothing stands out. */
export function likelyCode(cwd: string, patterns: PatternEntry[], task: Task): PatternEntry[] {
    const entries = callableEntries(patterns);
    const found = [...new Set([...byMeaning(entries, task.meaning), ...byWords(entries, task)])];
    const kept: PatternEntry[] = [];
    const names = new Map<string, number>();
    const files = new Map<string, number>();
    for (const entry of found) {
        if (kept.length === MOST_NAMES) break;
        const already = files.get(entry.file) ?? 0;
        const homes = names.get(entry.name) ?? 0;
        if (homes === MOST_HOMES || already === MOST_OF_FILE || (!already && files.size === MOST_FILES) || !readText(path.join(cwd, entry.file))?.includes(entry.name)) continue;
        files.set(entry.file, already + 1);
        names.set(entry.name, homes + 1);
        kept.push(entry);
    }
    return kept;
}

/** Candidates as they are listed, a line to a file: `src/money.ts: formatMoney, Ledger.balance`. */
export function namesByFile(entries: PatternEntry[]): string[] {
    const byFile = new Map<string, Set<string>>();
    for (const p of entries) byFile.set(p.file, (byFile.get(p.file) ?? new Set()).add(p.container ? `${p.container}.${p.name}` : p.name));
    return [...byFile].map(([file, names]) => `${file}: ${[...names].join(', ')}`);
}

function byMeaning(entries: PatternEntry[], meaning: number[] | undefined): PatternEntry[] {
    if (!meaning?.length) return [];
    // As the index file keeps them: a reader that compares no names leaves its vectors packed.
    const vector = (p: PatternEntry) => (typeof p.embedding === 'string' ? unpackVector(p.embedding) : p.embedding ?? []);
    const near = entries.map(p => ({ p, score: cosineSimilarity(meaning, vector(p)) })).filter(r => r.score >= ON_THE_LIST).sort((a, b) => b.score - a.score);
    return near.length && near[0].score >= SEMANTIC_MATCH_FLOOR ? near.slice(0, MOST_NAMES).map(r => r.p) : [];
}

function byWords(entries: PatternEntry[], { goal, files = [] }: Task): PatternEntry[] {
    const said = [...stems(goal, KEPT), ...(goal.toLowerCase().match(/\b[a-z]{2}\b/g) ?? []).filter(w => alsoSaid(w).size)].slice(0, MOST_WORDS);
    if (said.length < 2 || !entries.length) return [];
    const ofFile = new Map<string, Set<string>>();
    const words = entries.map((p): Words => {
        const place = ofFile.get(p.file) ?? stems(p.file.replace(/\.\w+$/, '').split('/').slice(-3).join(' '));
        ofFile.set(p.file, place);
        return { name: stems(p.name, KEPT), around: new Set([...place, ...stems(`${p.container ?? ''} ${p.description.split(/\.\s/)[0].slice(0, 160)}`, KEPT)]) };
    });
    const rarity = rarityOf(words);
    const folders = new Set(files.map(f => path.posix.dirname(f)));
    const scored = entries.map((p, i) => ({ p, score: scoreOf(words[i], said, rarity) * (files.includes(p.file) || folders.has(path.posix.dirname(p.file)) ? 1.5 : 1) }))
        .filter(r => r.score > 0).sort((a, b) => b.score - a.score || a.p.name.length - b.p.name.length);
    if (!scored.length || scored[0].score < STANDS_OUT * rarity('')) return [];
    return scored.filter(r => r.score >= NEAR_BEST * scored[0].score).slice(0, 3 * MOST_NAMES).map(r => r.p);
}

/** How telling a word is here: one on every second function says nothing, one on two of them nearly names it. */
function rarityOf(words: Words[]): (word: string) => number {
    const seen = new Map<string, number>();
    for (const w of words) for (const word of new Set([...w.name, ...w.around])) seen.set(word, (seen.get(word) ?? 0) + 1);
    return word => Math.log(1 + words.length / (1 + (seen.get(word) ?? 0)));
}

/**
 * How well an entry's words answer the task's: each word of the task once, by the best place it or another word for it
 * is found. Nothing for one whose name shares no idea, or that shares one only, unless that one is telling: a rare word
 * of the task itself, or the whole of a rare name ("shorten" alone finds `truncate`).
 */
function scoreOf(words: Words, said: string[], rarity: (word: string) => number): number {
    let score = 0;
    let ideas = 0;
    const named = new Set<string>();
    const used = new Set<string>();
    for (const word of said) {
        let best = 0;
        let by = '';
        const weigh = (w: string, share: number) => {
            const place = words.name.has(w) ? IN_NAME : words.around.has(w) ? AROUND : 0;
            // "waits" and "typing" both meet `debounce`: one name, a little surer. "Save" and "spreadsheet" find two words of `downloadCsv`.
            const worth = place * share * rarity(w) * (used.has(w) ? AGAIN : 1);
            if (worth <= best) return;
            best = worth;
            by = w;
        };
        weigh(word, 1);
        for (const other of alsoSaid(word)) weigh(other, OTHER_WORD);
        if (!by) continue;
        ideas++;
        score += best;
        used.add(by);
        if (words.name.has(by)) named.add(by);
    }
    const whole = named.size === words.name.size;
    const [only] = named;
    const telling = named.size === 1 && (whole || said.includes(only)) && rarity(only) >= TELLING * rarity('');
    if (!named.size || (ideas < 2 && !telling)) return 0;
    return score * (1 - IN_PART + IN_PART * named.size / words.name.size);
}
