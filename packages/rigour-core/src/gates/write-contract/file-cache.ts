/**
 * Source files as the row flow reads them, kept for the life of the process and keyed by each file's path, size and
 * modification time (as the migrations are): an edit hook or a long-lived server reads a file again only when it
 * changes. A file's import specifiers are read once with it; its syntax tree only when the flow needs it.
 */
import fs from 'fs';
import ts from 'typescript';

interface Entry {
    key: string;
    text: string;
    specifiers?: string[];
    source?: ts.SourceFile;
}

/** Enough for a few large repositories; the oldest file is dropped past it. */
const MAX_FILES = 20000;
const files = new Map<string, Entry | null>();
const IMPORT = /\b(?:from|import)\s*\(?\s*['"]([^'"\n]+)['"]/g;

/** The file's text, or undefined when it cannot be read. */
export function fileText(file: string): string | undefined {
    return entry(file)?.text;
}

/** The module specifiers its imports and re-exports name. */
export function fileSpecifiers(file: string): string[] {
    const found = entry(file);
    if (!found) return [];
    found.specifiers ??= [...found.text.matchAll(IMPORT)].map(match => match[1]);
    return found.specifiers;
}

/** The file parsed. */
export function fileSource(file: string): ts.SourceFile | undefined {
    const found = entry(file);
    if (!found) return undefined;
    found.source ??= ts.createSourceFile(file, found.text, ts.ScriptTarget.Latest, true);
    return found.source;
}

function entry(file: string): Entry | undefined {
    const stat = statOf(file);
    const key = stat ? `${stat.size}\u0000${stat.mtimeMs}` : undefined;
    const cached = files.get(file);
    if (cached !== undefined && (cached?.key ?? undefined) === key) return cached ?? undefined;
    const text = key ? readText(file) : undefined;
    const fresh = text === undefined || !key ? null : { key, text };
    files.delete(file);
    files.set(file, fresh);
    if (files.size > MAX_FILES) files.delete(files.keys().next().value!);
    return fresh ?? undefined;
}

function statOf(file: string): fs.Stats | undefined {
    try {
        const stat = fs.statSync(file);
        return stat.isFile() ? stat : undefined;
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
