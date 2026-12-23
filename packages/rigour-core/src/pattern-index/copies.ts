/**
 * A function's code found again under any name, by the hashes the index keeps of each body (fingerprint.ts). The index
 * is a list made earlier, so an original is looked up in its file before it is named: one since deleted, or changed so
 * it is no longer the same code, is no original.
 */
import fs from 'fs';
import path from 'path';
import { isTestFile } from '../review/test-files.js';
import { patternsOf } from './declarations.js';
import type { KnownCode } from './lookup.js';
import { isCalledCode } from './reusable.js';
import type { PatternEntry } from './types.js';

export interface Original {
    /** The entry as its file declares it now. */
    entry: PatternEntry;
    /** The same code with its variables renamed, not word for word. */
    renamed: boolean;
}

type Hashes = Pick<PatternEntry, 'bodyHash' | 'shapeHash'>;

/** The code `copy` is a copy of, somewhere `where` allows, word for word before one with renamed variables; undefined when there is none. */
export function originalOf<T extends KnownCode>(cwd: string, copy: Hashes, patterns: T[], where: (entry: T) => boolean): Original | undefined {
    if (!copy.shapeHash) return undefined;
    const same = patterns.filter(p => p.shapeHash === copy.shapeHash && isCalledCode(p.file) && !isTestFile(p.file) && where(p));
    const ranked = [...same.filter(p => p.bodyHash === copy.bodyHash), ...same.filter(p => p.bodyHash !== copy.bodyHash)];
    // What others can already call is the one to name.
    for (const p of [...ranked.filter(r => r.exported), ...ranked.filter(r => !r.exported)]) {
        const entry = asItIsNow(cwd, p, now => now.shapeHash === copy.shapeHash);
        if (entry) return { entry, renamed: entry.bodyHash !== copy.bodyHash };
    }
    return undefined;
}

/** An entry in its file as it stands, the one nearest to where the index saw it; undefined when the file no longer declares it so. */
export function asItIsNow(cwd: string, { file, name, line }: KnownCode, same: (entry: PatternEntry) => boolean): PatternEntry | undefined {
    const text = readText(path.join(cwd, file));
    if (text === undefined || !text.includes(name)) return undefined;
    return patternsOf(path.join(cwd, file), text, cwd).filter(p => p.name === name && same(p)).sort((a, b) => Math.abs(a.line - line) - Math.abs(b.line - line))[0];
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
    if (/\.php$/i.test(file) && !piece.includes('<?')) return patternsOf(file, `<?php ${piece}`, root);
    const code = MARKUP.test(file) && !/<script\b/i.test(piece) ? `<script lang="ts">${piece}</script>` : piece;
    const found = patternsOf(file, code, root);
    if (!/\.([cm]?[jt]sx?|vue|svelte)$/i.test(file) || found.some(p => p.bodyHash) || (MARKUP.test(file) && code === piece)) return found;
    const methods = patternsOf(file, code.replace(piece, () => `class ${NAMELESS} { ${piece}\n}`), root).filter(p => p.type === 'method');
    return [...found, ...methods.map(({ container: _container, ...method }) => method)];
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
