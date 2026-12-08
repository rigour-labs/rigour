/**
 * Writes a change feeds without touching them: a change to a builder or a caller, where the write itself is in a
 * file the change left alone. The writes in the files near the changed ones in the import graph (the files that
 * import them, two imports away, and what those import) are judged, and each one whose rows the flow read from a
 * changed file is reported there: at the line that made the key optional when there is one, naming where the write is.
 *
 * The reach is bounded (imports away, files judged, time). A bound that leaves out a file with a write is never
 * silent: the changed file gets a write not judged (limit), so readiness does not count the check as verified.
 */
import path from 'path';
import { judgeWrite, type Database } from './findings.js';
import { fileText } from './file-cache.js';
import { CANDIDATE, SKIPPED } from './files.js';
import type { WriteJudgement } from './index.js';
import { attributeFed } from './downstream-report.js';
import { LimitReached } from './shape.js';
import type { Sources } from './sources.js';
import { findWrites } from './writes.js';

const MAX_HOPS = 2;
/** Files with writes judged for one run's change: past it, writes further away are not looked at. */
const MAX_FILES = 20;
const BEYOND = `rows from this file may reach writes beyond ${MAX_HOPS} imports or ${MAX_FILES} files; run \`rigour check\``;

/** One changed file's reach: files with writes near it, by imports away, and whether a file with a write lies past the bound. */
interface Reach { file: string; near: Map<string, number>; beyond: boolean }

export function downstreamJudgement(changed: string[], sources: Sources, databases: Database[]): WriteJudgement {
    const judgement: WriteJudgement = { findings: [], unjudged: [] };
    const changedFiles = new Set(changed.map(file => sources.absolute(file)));
    const reaches = [...changedFiles].map(file => reachOf(file, changedFiles, sources));
    const ranked = rank(reaches);
    const judged = new Set<string>();
    for (const file of ranked.slice(0, MAX_FILES)) {
        if (!judgeFile(file, reaches, sources, databases, judgement)) break;
        judged.add(file);
    }
    for (const reach of reaches) {
        if (reach.beyond || [...reach.near.keys()].some(file => !judged.has(file))) limited(judgement, reach.file, sources);
    }
    return judgement;
}

/** The files with writes near one changed file: what it imports, its importers up to two imports away, and what they import. */
function reachOf(file: string, changed: Set<string>, sources: Sources): Reach {
    const near = new Map<string, number>();
    const seen = new Set([file]);
    const add = (files: string[], hop: number) => {
        for (const f of files) if (!changed.has(f) && !near.has(f) && hasWrite(f)) near.set(f, hop);
    };
    try {
        add(sources.importsOf(file), 1);
        let frontier = [file];
        for (let hop = 1; hop <= MAX_HOPS; hop++) {
            frontier = [...new Set(frontier.flatMap(f => sources.importersOf(f)))].filter(f => !seen.has(f));
            for (const f of frontier) seen.add(f);
            add([...frontier, ...frontier.flatMap(f => sources.importsOf(f))], hop);
        }
        return { file, near, beyond: pastBound(frontier, near, changed, seen, sources) };
    } catch (error) {
        if (error instanceof LimitReached) return { file, near, beyond: true };
        throw error;
    }
}

/** A file with a write one import past the bound: an importer of the last ones reached, or what it imports. */
function pastBound(frontier: string[], near: Map<string, number>, changed: Set<string>, seen: Set<string>, sources: Sources): boolean {
    const next = [...new Set(frontier.flatMap(f => sources.importersOf(f)))].filter(f => !seen.has(f));
    return [...next, ...next.flatMap(f => sources.importsOf(f))].some(f => !changed.has(f) && !near.has(f) && hasWrite(f));
}

function hasWrite(file: string): boolean {
    return !SKIPPED.test(file.split(path.sep).join('/')) && CANDIDATE.test(fileText(file) ?? '');
}

/** Every file in reach, once: nearest first, then by path, so the same change always judges the same files. */
function rank(reaches: Reach[]): string[] {
    const distance = new Map<string, number>();
    for (const reach of reaches) for (const [file, hop] of reach.near) distance.set(file, Math.min(hop, distance.get(file) ?? hop));
    const changed = new Set(reaches.map(reach => reach.file));
    return [...distance].filter(([file]) => !changed.has(file)).sort(([a, x], [b, y]) => x - y || a.localeCompare(b)).map(([file]) => file);
}

/** Judges one file's writes for the changed files they are fed from; false when time ran out first. */
function judgeFile(file: string, reaches: Reach[], sources: Sources, databases: Database[], judgement: WriteJudgement): boolean {
    const text = fileText(file);
    try {
        sources.checkTime();
        for (const write of text ? findWrites(sources.relative(file), text, sources) : []) {
            const fed = reaches.find(reach => write.feeds?.has(reach.file));
            if (fed) attributeFed(judgement, write, judgeWrite(write, databases), { file: fed.file, relative: sources.relative(fed.file), at: sources.relative(file) });
            else if (write.unreadable === 'limit') for (const reach of reaches.filter(r => r.near.has(file))) limited(judgement, reach.file, sources);
        }
        return true;
    } catch (error) {
        if (error instanceof LimitReached) return false;
        throw error;
    }
}

/** A changed file whose rows may reach a write the bounds left out: a write not judged, on the whole file. */
function limited(judgement: WriteJudgement, file: string, sources: Sources): void {
    const relative = sources.relative(file);
    if (judgement.unjudged.some(entry => entry.file === relative && entry.note === BEYOND)) return;
    const lines = Array.from({ length: (fileText(file) ?? '').split('\n').length }, (_, i) => i + 1);
    judgement.unjudged.push({ file: relative, line: 1, lines, reason: 'limit', note: BEYOND });
}
