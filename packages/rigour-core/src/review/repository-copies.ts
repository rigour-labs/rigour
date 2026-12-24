/**
 * A copy of code the repository already has: a function the change adds whose body stands somewhere else, in a file the
 * change never touched, under any name and in any language the pattern index reads. Two copies drift: the next fix lands
 * in one. A function that only moved is no copy, and neither is one written again in a test, an example or a migration.
 */
import path from 'path';
import { indexInMemory } from '../context/automatic-index.js';
import { calledAs, differsSaid, originalOf, readText, type Original } from '../pattern-index/copies.js';
import { CODE_EXTENSIONS, patternsOf } from '../pattern-index/declarations.js';
import { isCalledCode } from '../pattern-index/reusable.js';
import type { PatternEntry } from '../pattern-index/types.js';
import type { Config, Failure } from '../types/index.js';
import { isMinified } from './generated-files.js';
import { isTestFile } from './test-files.js';

/** The share of a function's lines the change must have written for it to be new here, and must have taken out elsewhere for it to be moved. */
const MOSTLY = 0.7;

export interface ReviewedChange {
    changedLines: Record<string, Set<number>>;
    /** The whole change, whatever part of it is reviewed: a function moved out of another file is moved all the same. */
    diff: string;
}

/** The copies among the functions a change adds. `known`: what duplicate-functions.ts already said of the files the change touched. */
export async function repositoryCopyFailures(cwd: string, change: ReviewedChange, config: Config, known: Failure[] = []): Promise<Failure[]> {
    if (!config.gates.duplicate_functions?.enabled) return [];
    const added = addedFunctions(cwd, change).filter(p => !known.some(f => f.files?.[0] === p.file && f.line === p.line));
    if (!added.length) return [];
    const { patterns } = await indexInMemory(cwd);
    const isAdded = new Set(added.map(place));
    return added.flatMap(copy => {
        // Of two copies the change adds, one is the other's original: the one that comes first.
        const original = originalOf(cwd, copy, { text: readText(path.join(cwd, copy.file)) ?? '' }, patterns, p => place(p) !== place(copy) && (!isAdded.has(place(p)) || place(p) < place(copy)));
        return original ? [failure(copy, original)] : [];
    });
}

const place = (p: PatternEntry) => `${p.file}\u0000${String(p.line).padStart(7, '0')}`;

/** The functions the change wrote, of a size worth comparing, that it did not just take from somewhere else. */
function addedFunctions(cwd: string, { changedLines, diff }: ReviewedChange): PatternEntry[] {
    const removed = new Set(diff.split('\n').filter(line => line.startsWith('-') && !line.startsWith('--- ')).map(line => line.slice(1).trim()));
    return Object.entries(changedLines).flatMap(([file, changed]) => {
        if (!changed.size || !CODE_EXTENSIONS.includes(path.extname(file).toLowerCase()) || isTestFile(file) || !isCalledCode(file)) return [];
        const text = readText(path.join(cwd, file));
        if (text === undefined || isMinified(text)) return [];
        const lines = text.split('\n');
        return patternsOf(path.join(cwd, file), text, cwd).filter(p => {
            if (!p.shapeHash || !changed.has(p.line)) return false;
            const own = lines.slice(p.line - 1, p.endLine).map((line, i) => ({ line: line.trim(), at: p.line + i })).filter(l => /\w/.test(l.line));
            const share = (of: (l: { line: string; at: number }) => boolean) => own.filter(of).length / own.length;
            return share(l => changed.has(l.at)) >= MOSTLY && share(l => removed.has(l.line)) < MOSTLY;
        });
    });
}

function failure(copy: PatternEntry, { entry, renamed, differs }: Original): Failure {
    const where = `${entry.file}:${entry.line}`;
    return {
        id: 'duplicate-function',
        title: 'Duplicate function',
        details: `\`${copy.name}\` has the same body as ${calledAs(entry)} in \`${where}\`${renamed ? ', with its variables renamed' : ''}${differs.length ? `, but ${differsSaid(differs)}` : ''}: two copies drift, and the next fix lands in one.`,
        severity: 'medium',
        provenance: 'traditional',
        files: [copy.file],
        line: copy.line,
        hint: differs.length ? 'Keep one that takes what differs, or leave both where they only look alike.' : `Keep one: call \`${entry.name}\`${entry.exported ? '' : ' (export it, or move it somewhere both can import)'}, or extract the shared body.`,
    };
}
