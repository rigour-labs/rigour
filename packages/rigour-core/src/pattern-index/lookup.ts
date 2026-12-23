/**
 * What an edit is compared with, and no more of the index than that (`patterns.lookup.json`): the code that could be
 * the original of a copy, by its body's hashes, and the code that can be called, by its name. Columns, since they are
 * read before every edit: they parse several times faster than as many objects, and only what matches becomes one.
 *
 * It is written with the index and says which one it was made from: one that does not match is not used, and the whole
 * index is read instead. What it leaves out is decided when it is written, by this version's rules: a change to
 * reusable.ts or test-files.ts that keeps more needs a new INDEX_VERSION.
 */
import { isTestFile } from '../review/test-files.js';
import { writeWhole } from '../utils/write-whole.js';
import { besideIndex, byFile, changesIn, changesPath, textOf, type FileChange, type Held } from './index-changes.js';
import { callableEntries, isCalledCode, ofFewHomes } from './reusable.js';
import type { IndexedFile, PatternEntry, PatternIndex, PatternType } from './types.js';

/** As much of an entry as finding it again takes. */
export type KnownCode = Pick<PatternEntry, 'file' | 'name' | 'line' | 'type' | 'exported' | 'bodyHash' | 'shapeHash'>;
/** One an edit is compared with: `fileHash` is the text (hashContent) it was read from, so in the same text it is where it was. */
export type ReadCode = KnownCode & { endLine: number; fileHash?: string };

export interface KnownForEdit {
    /** The product's code with this body, whatever its variables are called. */
    withShape(shapeHash: string): ReadCode[];
    /** What can be called from elsewhere by a name of its own (reusableEntries), of the names in lower case that `named` allows. */
    callable(named: (lowerCaseName: string) => boolean): ReadCode[];
}

interface LookupFile extends Held {
    /** The index this was made from. */
    of: string;
    /** Every file the index holds, also those with nothing to look up, and the text of each. */
    files: string[];
    hashes: string[];
    file: number[];
    name: string[];
    line: number[];
    endLine: number[];
    type: PatternType[];
    exported: number[];
    callable: number[];
    /** The body's hashes, where it is worth comparing. */
    body: string[];
    shape: string[];
}

export const lookupPath = (indexPath: string) => besideIndex(indexPath, 'lookup.json');

type Columns = Omit<LookupFile, 'of' | keyof Held>;

function columnsOf(patterns: PatternEntry[], indexed: IndexedFile[]): Columns {
    const callable = new Set(callableEntries(patterns));
    const compared = (p: PatternEntry) => !!p.shapeHash && isCalledCode(p.file) && !isTestFile(p.file);
    const entries = patterns.filter(p => callable.has(p) || compared(p));
    const files = indexed.map(f => f.path);
    const at = new Map(files.map((file, i) => [file, i]));
    for (const { file } of entries) if (!at.has(file)) at.set(file, files.push(file) - 1);
    return {
        files,
        hashes: indexed.map(f => f.hash),
        file: entries.map(p => at.get(p.file)!),
        name: entries.map(p => p.name),
        line: entries.map(p => p.line),
        endLine: entries.map(p => p.endLine),
        type: entries.map(p => p.type),
        exported: entries.map(p => Number(p.exported)),
        callable: entries.map(p => Number(callable.has(p))),
        body: entries.map(p => (compared(p) ? p.bodyHash ?? '' : '')),
        shape: entries.map(p => (compared(p) ? p.shapeHash! : '')),
    };
}

export function saveLookup(index: PatternIndex, indexPath: string): void {
    const lookup: LookupFile = { of: index.id ?? '', ...(index.changesUntil ? { changesUntil: index.changesUntil } : {}), ...(index.folded ? { folded: index.folded } : {}), ...columnsOf(index.patterns, index.files ?? []) };
    writeWhole(lookupPath(indexPath), JSON.stringify(lookup));
}

/** The lookup made from the index `id`, with the changes since; undefined when there is none for it. */
export function readLookup(indexPath: string, id: string): KnownForEdit | undefined {
    // The log first: one folded meanwhile is in the lookup read after it, and says so.
    const log = textOf(changesPath(indexPath));
    try {
        const lookup = JSON.parse(textOf(lookupPath(indexPath))) as LookupFile;
        return lookup.of === id ? knownIn(lookup, changesIn(log, lookup)) : undefined;
    } catch {
        return undefined;
    }
}

/** What an edit is compared with, out of the whole index. */
export function knownInIndex(index: PatternIndex): KnownForEdit {
    return knownIn(columnsOf(index.patterns, index.files ?? []), []);
}

/** A lookup as an edit asks it: what it says of a file read again since does not count. */
function knownIn(lookup: Columns, changes: FileChange[]): KnownForEdit {
    const changed = new Set(changes.map(c => c.file));
    const parts = [lookup, ...changes.flatMap(({ read }) => (read ? [columnsOf(read.patterns, [read.info])] : []))];
    const take = (taken: (part: Columns, i: number) => boolean) => parts
        .flatMap(part => entriesOf(part, i => taken(part, i) && !(part === lookup && changed.has(part.files[part.file[i]]))))
        .sort(byFile(p => p.file));
    return {
        withShape: shapeHash => take((part, i) => part.shape[i] === shapeHash),
        callable: named => {
            const lower = new Map(parts.map(part => [part, part.name.map(name => name.toLowerCase())]));
            const wanted = new Set(parts.flatMap(part => lower.get(part)!.filter((name, i) => part.callable[i] && named(name))));
            // Every home of a name is taken, so that they can be counted.
            return ofFewHomes(take((part, i) => !!part.callable[i] && wanted.has(lower.get(part)![i])));
        },
    };
}

function entriesOf(part: Columns, taken: (i: number) => boolean): ReadCode[] {
    const entries: ReadCode[] = [];
    for (let i = 0; i < part.name.length; i++) {
        if (!taken(i)) continue;
        entries.push({
            file: part.files[part.file[i]], fileHash: part.hashes[part.file[i]], name: part.name[i], line: part.line[i], endLine: part.endLine[i],
            type: part.type[i], exported: !!part.exported[i], bodyHash: part.body[i] || undefined, shapeHash: part.shape[i] || undefined,
        });
    }
    return entries;
}
