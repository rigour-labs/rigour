/**
 * A function's code found again under any name, by the hashes the index keeps of each body (fingerprint.ts). The index
 * is a list made earlier, so an original is looked up in its file before it is named: one since deleted, or changed so
 * it is no longer the same code, is no original. What the two bodies' names stand for is compared then too: the same
 * words over another list of currencies are nearly the same code, and are said to be no more (same-meaning.ts).
 */
import fs from 'fs';
import path from 'path';
import { isTestFile } from '../review/test-files.js';
import { readDeclared } from './declarations.js';
import type { KnownCode } from './lookup.js';
import { isCalledCode } from './reusable.js';
import { differences, TAKES, type FunctionAt } from './same-meaning.js';
import type { PatternEntry } from './types.js';

export interface Original {
    /** The entry as its file declares it now. */
    entry: PatternEntry;
    /** The same code with its variables renamed, not word for word. */
    renamed: boolean;
    /** What is not the same all the same: a constant, an import, a default, a type. Empty when one can stand in for the other. */
    differs: string[];
}

/** Where the copy was read: a file as it stands, or the text about to be written into one that may hold more. */
export interface Written {
    text: string;
    /** The file the text is a piece of, as it stands. */
    rest?: string;
}

/** Of several originals, how many are compared for one that is the same in all: most copies have one. */
const COMPARED = 5;

/** The code `copy` is a copy of, somewhere `where` allows, word for word before one with renamed variables; undefined when there is none. */
export function originalOf<T extends KnownCode>(cwd: string, copy: PatternEntry, written: Written, patterns: T[], where: (entry: T) => boolean): Original | undefined {
    if (!copy.shapeHash) return undefined;
    const same = patterns.filter(p => p.shapeHash === copy.shapeHash && isCalledCode(p.file) && !isTestFile(p.file) && where(p));
    const ranked = [...same.filter(p => p.bodyHash === copy.bodyHash), ...same.filter(p => p.bodyHash !== copy.bodyHash)];
    // What others can already call is the one to name.
    const originals: Original[] = [];
    for (const p of [...ranked.filter(r => r.exported), ...ranked.filter(r => !r.exported)]) {
        const now = foundNow(cwd, p, entry => entry.shapeHash === copy.shapeHash);
        if (!now) continue;
        const { entry, at } = now;
        const own = functionIn(cwd, copy, written);
        const original = { entry, renamed: entry.bodyHash !== copy.bodyHash, differs: own && at ? differences(own, at) : [] };
        if (!original.differs.length) return original;
        if (originals.push(original) === COMPARED) break;
    }
    return originals[0];
}

/** The copy's own function, in the text it was read from. */
function functionIn(cwd: string, copy: PatternEntry, { text, rest }: Written): FunctionAt | undefined {
    const file = path.join(cwd, copy.file);
    for (const { entries, source } of readings(file, text, cwd)) {
        const entry = entries.find(e => e.name === copy.name && e.line === copy.line && e.bodyHash === copy.bodyHash);
        const found = entry && source?.found.get(entry);
        if (source && found) return { source, found, ...(rest === undefined ? {} : { rest: { source: readDeclared(file, rest, cwd).source } }) };
    }
    return undefined;
}

/** How what differs is said: "`LIMIT` and what it takes or returns are not the same there". */
export function differsSaid(differs: string[]): string {
    const names = differs.slice(0, 3).map(name => (name === TAKES ? name : `\`${name}\``));
    const more = differs.length > 3 ? ' and more' : '';
    return `${names.length > 1 && !more ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join(', ')}${more} ${differs.length > 1 ? 'are' : 'is'} not the same there`;
}

/** An entry in its file as it stands, the one nearest to where the index saw it; undefined when the file no longer declares it so. */
export function asItIsNow(cwd: string, known: KnownCode, same: (entry: PatternEntry) => boolean): PatternEntry | undefined {
    return foundNow(cwd, known, same)?.entry;
}

function foundNow(cwd: string, { file, name, line }: KnownCode, same: (entry: PatternEntry) => boolean): { entry: PatternEntry; at?: FunctionAt } | undefined {
    const text = readText(path.join(cwd, file));
    if (text === undefined || !text.includes(name)) return undefined;
    const { entries, source } = readDeclared(path.join(cwd, file), text, cwd);
    const entry = entries.filter(p => p.name === name && same(p)).sort((a, b) => Math.abs(a.line - line) - Math.abs(b.line - line))[0];
    const found = entry && source?.found.get(entry);
    return entry && { entry, ...(source && found ? { at: { source, found } } : {}) };
}

export function readText(file: string): string | undefined {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
}

const MARKUP = /\.(vue|svelte)$/i;

/**
 * What a piece of a file declares, before it is in one: an edit's new text is often a method without its class, or
 * code without the `<?php` or `<script>` it will stand in. Lines are the piece's own.
 */
export function declaredIn(file: string, piece: string, root: string): PatternEntry[] {
    const [found, asMethods] = readings(file, piece, root);
    return [...found.entries, ...(asMethods?.entries ?? []).filter(p => p.type === 'method').map(({ container: _container, ...method }) => method)];
}

/** The piece read as it is, and as the methods of a class when it declares nothing that runs by itself. */
function readings(file: string, piece: string, root: string): Array<ReturnType<typeof readDeclared>> {
    if (/\.php$/i.test(file) && !piece.includes('<?')) return [readDeclared(file, `<?php ${piece}`, root)];
    const code = MARKUP.test(file) && !/<script\b/i.test(piece) ? `<script lang="ts">${piece}</script>` : piece;
    const found = readDeclared(file, code, root);
    if (!/\.([cm]?[jt]sx?|vue|svelte)$/i.test(file) || found.entries.some(p => p.bodyHash) || (MARKUP.test(file) && code === piece)) return [found];
    return [found, readDeclared(file, code.replace(piece, () => `class ${NAMELESS} { ${piece}\n}`), root)];
}

const NAMELESS = '_';

/** An entry as it is told to someone: `formatMoney(cents: number): string`, `Ledger.add(cents: number)`; a signature that says its own name as it is written. */
export function calledAs(p: PatternEntry, max = 100): string {
    const signature = p.signature.replace(/\s+/g, ' ').trim();
    const owner = p.container ? `${p.container}.` : '';
    const said = signature.includes(p.name) ? `${signature}${owner ? ` in ${p.container}` : ''}` : `${owner}${p.name}${signature}`;
    return `\`${clip(said, max)}\``;
}

export function clip(text: string, max: number): string {
    const plain = text.replace(/\s+/g, ' ').trim();
    return plain.length <= max ? plain : `${plain.slice(0, max - 1).trimEnd()}…`;
}
