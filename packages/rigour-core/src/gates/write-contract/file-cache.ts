/**
 * Source files as the row flow reads them, kept for the life of the process and keyed by each file's path, size and
 * modification time (as the migrations are): an edit hook or a long-lived server reads a file again only when it
 * changes. A file's import specifiers are read once with it; its syntax tree only when the flow needs it.
 */
import fs from 'fs';
import ts from 'typescript';
import { MAX_READ_MB } from './confined.js';

interface Entry {
    key: string;
    text: string;
    specifiers?: string[];
    source?: ts.SourceFile;
}

/**
 * Least recently used first, bounded by entries and by an estimate of the memory they hold (text as UTF-16, and a
 * syntax tree at about ten times its text), so a long-lived process (MCP, Studio) stays within a few hundred MB.
 */
const MAX_ENTRIES = 5000;
const MAX_BYTES = 256 * 1024 * 1024;
const TREE_FACTOR = 10;
const files = new Map<string, Entry>();
let bytes = 0;
/** An import, re-export, `require()` or `import()` specifier; a template literal counts when it has no substitution. */
const IMPORT = /\b(?:from\s*|(?:import|require)\s*\(?\s*)['"`]([^'"`$\n]+)['"`]/g;

/** The file's text, or undefined when it cannot be read or is past the size cap (confined.ts). */
export function fileText(file: string): string | undefined {
    return entry(file)?.text;
}

/** The module specifiers its imports, re-exports and `require()` calls name. */
export function fileSpecifiers(file: string): string[] {
    const found = entry(file);
    if (!found) return [];
    found.specifiers ??= [...found.text.matchAll(IMPORT)].map(match => match[1]);
    return found.specifiers;
}

/** The file parsed. */
export function fileSource(file: string): ts.SourceFile | undefined {
    const found = entry(file);
    if (!found || found.source) return found?.source;
    found.source = ts.createSourceFile(file, found.text, ts.ScriptTarget.Latest, true);
    bytes += weight(found) - textWeight(found);
    evict();
    return found.source;
}

function entry(file: string): Entry | undefined {
    const stat = statOf(file);
    const key = stat ? `${stat.size}\u0000${stat.mtimeMs}` : undefined;
    const cached = files.get(file);
    if (cached) forget(file, cached);
    if (!key) return undefined;
    const text = cached?.key === key ? cached.text : readText(file);
    if (text === undefined) return undefined;
    const fresh: Entry = cached?.key === key ? cached : { key, text };
    files.set(file, fresh);
    bytes += weight(fresh);
    evict();
    return fresh;
}

function forget(file: string, cached: Entry): void {
    files.delete(file);
    bytes -= weight(cached);
}

function evict(): void {
    while (files.size > MAX_ENTRIES || (bytes > MAX_BYTES && files.size > 1)) {
        const [oldest, cached] = files.entries().next().value!;
        forget(oldest, cached);
    }
}

function textWeight(cached: Entry): number {
    return cached.text.length * 2;
}

function weight(cached: Entry): number {
    return textWeight(cached) * (cached.source ? TREE_FACTOR : 1);
}

function statOf(file: string): fs.Stats | undefined {
    try {
        const stat = fs.statSync(file);
        return stat.isFile() && stat.size <= MAX_READ_MB * 1024 * 1024 ? stat : undefined;
    } catch {
        return undefined;
    }
}

function readText(file: string): string | undefined {
    try {
        return fs.readFileSync(file, 'utf-8');
    } catch {
        return undefined;
    }
}
