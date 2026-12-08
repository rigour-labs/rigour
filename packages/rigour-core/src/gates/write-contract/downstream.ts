/**
 * Writes a change feeds without touching them: a change to a builder or a caller, where the write itself is in a
 * file the change left alone. The writes in the files near the changed ones in the import graph (the files that
 * import them, as many imports away as the run follows (bounds.ts), and what those import) are judged, and each one
 * whose rows the flow read from a changed file is reported there: at the line that made the key optional when there is
 * one, naming where the write is.
 *
 * Only what can carry rows is followed (carriers.ts): an export, through the importers that name it, and the code that
 * calls what the file imports. The reach is bounded (imports away, files judged, time). A bound that leaves out a file
 * with a write is never silent: the changed file gets a write not judged (limit) on the lines of the carriers that lead
 * there, so a change elsewhere in the file (a type, an unrelated export) is not counted against it.
 */
import path from 'path';
import { beyond, type Reached } from './bounds.js';
import { mayWrite, reachedFrom } from './callee-closure.js';
import { ANY, CALLS, carriersOf, type Carriers } from './carriers.js';
import { judgeWrite, type Database } from './findings.js';
import { fileSource, fileText } from './file-cache.js';
import type { WriteJudgement } from './index.js';
import { attributeFed } from './downstream-report.js';
import { LimitReached } from './shape.js';
import type { Sources } from './sources.js';
import { unjudgedLabel, type UnjudgedReason } from './unjudged.js';
import { findWrites, type Write } from './writes.js';

const INDIRECT = /\bexport\s*\*|\brequire\s*\(|\bimport\s*\(/;

/**
 * One changed file's reach: files with writes near it, each with how many imports away and the carriers that lead
 * there; the carriers that lead past the import bounds, by the bound; and, when following stopped at a limit, what it
 * said (then every carrier is past it).
 */
interface Reach { file: string; carriers: Carriers; near: Map<string, { hop: number; via: Set<string> }>; beyond: Map<Reached, Set<string>>; note?: string; remark?: string }

export function downstreamJudgement(changed: string[], sources: Sources, databases: Database[]): WriteJudgement {
    const judgement: WriteJudgement = { findings: [], unjudged: [] };
    const changedFiles = new Set(changed.map(file => sources.absolute(file)));
    const reaches = [...changedFiles].flatMap(file => reachOf(file, changedFiles, sources));
    const ranked = rank(reaches);
    const judged = new Set<string>();
    let stop: LimitReached | undefined;
    for (const file of ranked.slice(0, sources.bounds.files)) {
        stop = judgeFile(file, reaches, sources, databases, judgement);
        if (stop) break;
        judged.add(file);
    }
    const cut = new Set(ranked.slice(sources.bounds.files));
    for (const reach of reaches) {
        leftOut(judgement, reach, { judged, cut, stop }, sources);
        if (reach.remark) (judgement.remarks ??= []).push({ file: sources.relative(reach.file), text: reach.remark, lines: [...new Set([...reach.carriers.values()].flat())].sort((a, b) => a - b) });
    }
    return judgement;
}

/** The files with writes near one changed file, by the carriers that lead there; none when nothing in it can carry rows. */
function reachOf(file: string, changed: Set<string>, sources: Sources): Reach[] {
    const source = fileSource(file);
    const carriers = source ? carriersOf(source) : new Map<string, number[]>();
    if (carriers.size === 0) return [];
    const reach: Reach = { file, carriers, near: new Map(), beyond: new Map() };
    const add = (files: string[], hop: number, via: Set<string>) => {
        for (const f of files) {
            if (changed.has(f) || !sources.holdsWrite(f)) continue;
            const entry = reach.near.get(f) ?? { hop, via: new Set<string>() };
            for (const name of via) entry.via.add(name);
            reach.near.set(f, { hop: Math.min(hop, entry.hop), via: entry.via });
        }
    };
    try {
        if (carriers.has(CALLS)) passOn(reach, reachedFrom(file, sources), 1, new Set([CALLS]), add);
        follow(reach, changed, sources, add);
    } catch (error) {
        if (!(error instanceof LimitReached)) throw error;
        stopped(reach, error, sources);
    }
    return [reach];
}

/**
 * Following stopped at a limit: a write not judged on every carrier. The one exception: importers could not be searched
 * at all, and nothing with a write was reached, in the file or what it imports. Then there is no write to count, and
 * that importers were not searched is said once. A stop is never silent.
 */
function stopped(reach: Reach, error: LimitReached, sources: Sources): void {
    const nothingReached = reach.near.size === 0 && !sources.holdsWrite(reach.file) && !sources.importsOf(reach.file).some(f => sources.holdsWrite(f));
    if (error.unsearched && error.note && nothingReached) {
        reach.remark = error.note;
        return;
    }
    pass(reach, 'hops', reach.carriers.keys());
    reach.note = error.unsearched && error.note ? notSearched(error.note) : error.note ?? beyond(sources.bounds);
}

/** These carriers lead past this bound. */
function pass(reach: Reach, bound: Reached, via: Iterable<string>): void {
    const past = reach.beyond.get(bound) ?? new Set<string>();
    for (const name of via) past.add(name);
    reach.beyond.set(bound, past);
}

/** The files judged, those past the files bound, and what stopped judging the rest (the run's time). */
interface Judged { judged: Set<string>; cut: Set<string>; stop: LimitReached | undefined }

/**
 * The carriers of one changed file that lead past a bound, each said with the bound it reached: imports away, files
 * judged, or what stopped judging the files in reach. When following stopped, what it said.
 */
function leftOut(judgement: WriteJudgement, reach: Reach, run: Judged, sources: Sources): void {
    for (const [bound, via] of reach.beyond) limited(judgement, reach, [...via], sources, reach.note ?? beyond(sources.bounds, bound));
    const left = [...reach.near].filter(([file]) => !run.judged.has(file));
    const vias = (files: typeof left) => files.flatMap(([, { via }]) => [...via]);
    limited(judgement, reach, vias(left.filter(([file]) => run.cut.has(file))), sources, reach.note ?? beyond(sources.bounds, 'files'));
    limited(judgement, reach, vias(left.filter(([file]) => !run.cut.has(file))), sources, reach.note ?? run.stop?.note ?? beyond(sources.bounds));
}

/** `importers not searched: X; …` as a write the edit may reach: `rows from this file may reach writes in importers that were not searched (X; …)`. */
function notSearched(note: string): string {
    const why = note.replace(/^importers not searched: /, '');
    return `rows from this file may reach writes in importers that were not searched (${why}${why.includes('rigour check') ? '' : '; run `rigour check` to judge now'})`;
}

type Add = (files: string[], hop: number, via: Set<string>) => void;

/**
 * Importers that name an export, up to the bound, with what they import. Importers still left past the bound may lead
 * to a write through files not read: a write not judged, unless the import graph shows none of them, nor anything that
 * imports them or that they import, has a write in it (mayWrite).
 */
function follow(reach: Reach, changed: Set<string>, sources: Sources, add: Add): void {
    const exported = [...reach.carriers.keys()].filter(name => name !== CALLS);
    const seen = new Set([reach.file]);
    let frontier = new Map<string, Set<string>>();
    for (const importer of sources.importersOf(reach.file)) {
        const via = named(importer, exported);
        if (via.size > 0) frontier.set(importer, via);
    }
    for (let hop = 1; hop <= sources.bounds.hops && frontier.size > 0; hop++) {
        for (const f of frontier.keys()) seen.add(f);
        for (const [f, via] of frontier) passOn(reach, reachedFrom(f, sources), hop, via, add);
        frontier = nextFrontier(frontier, seen, sources);
    }
    pastBound(reach, frontier, sources);
}

/** A reached file and what it calls into: near, judged; a write deeper still leads past the bound. */
function passOn(reach: Reach, reached: { near: string[]; deeper: boolean }, hop: number, via: Set<string>, add: Add): void {
    add(reached.near, hop, via);
    if (reached.deeper) pass(reach, 'calleeDepth', via);
}

/** Importers left past the bound: their carriers lead beyond it when what they reach may write. */
function pastBound(reach: Reach, frontier: Map<string, Set<string>>, sources: Sources): void {
    if (frontier.size === 0 || !mayWrite([...frontier.keys()], sources)) return;
    for (const via of frontier.values()) pass(reach, 'hops', via);
}

/** The importers of the frontier not yet seen, each led to by the carriers that led to the file it imports. */
function nextFrontier(frontier: Map<string, Set<string>>, seen: Set<string>, sources: Sources): Map<string, Set<string>> {
    const next = new Map<string, Set<string>>();
    for (const [f, via] of frontier) {
        for (const importer of sources.importersOf(f)) {
            if (seen.has(importer)) continue;
            const entry = next.get(importer) ?? new Set<string>();
            for (const name of via) entry.add(name);
            next.set(importer, entry);
        }
    }
    return next;
}

/** The exports an importer can be using: those it names, or all of them when it cannot be told (a default, `export *`, `require`). */
function named(importer: string, exported: string[]): Set<string> {
    const text = fileText(importer) ?? '';
    if (INDIRECT.test(text)) return new Set(exported);
    return new Set(exported.filter(name => name === ANY || mentions(text, name)));
}

/** The name written as a whole word (`$` and `_` are part of a name). */
function mentions(text: string, name: string): boolean {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`).test(text);
}


/** Every file in reach, once: nearest first, then by path, so the same change always judges the same files. */
function rank(reaches: Reach[]): string[] {
    const distance = new Map<string, number>();
    for (const reach of reaches) for (const [file, { hop }] of reach.near) distance.set(file, Math.min(hop, distance.get(file) ?? hop));
    const changed = new Set(reaches.map(reach => reach.file));
    return [...distance].filter(([file]) => !changed.has(file)).sort(([a, x], [b, y]) => x - y || a.localeCompare(b)).map(([file]) => file);
}

/** Judges one file's writes for the changed files they are fed from; the limit when one stopped it first (time). */
function judgeFile(file: string, reaches: Reach[], sources: Sources, databases: Database[], judgement: WriteJudgement): LimitReached | undefined {
    const text = fileText(file);
    try {
        sources.checkTime();
        for (const write of text ? findWrites(sources.relative(file), text, sources) : []) {
            const fed = reaches.find(reach => write.feeds?.has(reach.file));
            const judged = judgeWrite(write, databases);
            if (fed) attributeFed(judgement, write, judged, { file: fed.file, relative: sources.relative(fed.file), at: sources.relative(file) });
            // A write reached but not judged may be fed from the change, unseen: the edit gets it, with the write's own reason.
            else if (judged.unjudged) for (const reach of reaches) limited(judgement, reach, [...(reach.near.get(file)?.via ?? [])], sources, unjudgedNote(write, judged.unjudged, sources.relative(file)), judged.unjudged);
        }
        return undefined;
    } catch (error) {
        if (error instanceof LimitReached) return error;
        throw error;
    }
}

/** A changed file whose rows may reach a write the bounds left out: a write not judged, on the lines of the carriers that lead there. */
function limited(judgement: WriteJudgement, reach: Reach, via: string[], sources: Sources, note: string, reason: UnjudgedReason = 'limit'): void {
    const lines = [...new Set(via.flatMap(name => reach.carriers.get(name) ?? []))].sort((a, b) => a - b);
    if (lines.length === 0) return;
    const relative = sources.relative(reach.file);
    const entry = judgement.unjudged.find(e => e.file === relative && e.note === note);
    if (entry) entry.lines = [...new Set([...entry.lines, ...lines])].sort((a, b) => a - b);
    else judgement.unjudged.push({ file: relative, line: lines[0], lines, reason, note });
}

/** `rows from this file may reach the upsert at \`src/a.ts:4\`, not judged: rows built elsewhere`. */
function unjudgedNote(write: Write, reason: UnjudgedReason, at: string): string {
    return `rows from this file may reach the ${write.verb} at \`${at}:${write.line}\`, not judged: ${write.note ?? unjudgedLabel(reason)}`;
}
