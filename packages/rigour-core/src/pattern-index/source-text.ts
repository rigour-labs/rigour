/**
 * One file as the language extractors read it: its text, the same text with comments and strings blanked, its tokens,
 * and where each bracket closes; and the entry an extractor makes of a declaration it found there.
 */
import { bracketPairs, lex, type Lang, type Token } from './code-lexer.js';
import { fingerprint } from './fingerprint.js';
import { createPatternEntry, extractKeywords } from './indexer-helpers.js';
import type { PatternEntry, PatternType } from './types.js';

/** What an extractor found: offsets in the file's text, `end` past the last character. */
export interface Declaration {
    type: PatternType;
    name: string;
    start: number;
    end: number;
    signature: string;
    exported: boolean;
    description?: string;
    /** The class, module or type a method belongs to. */
    container?: string;
    /** What runs, without the declaration around it, and the names it takes: what copies are compared by. */
    body?: { from: number; to: number; params: string[]; locals?: Iterable<string> };
}

export class SourceText {
    readonly tokens: Token[];
    readonly masked: string;
    readonly lines: string[];
    readonly pairs: Map<number, number>;
    /** What was found here, by the entry made of it: for a closer look at one (same-meaning.ts), gone with the text otherwise. */
    readonly found = new Map<PatternEntry, Declaration>();
    private starts: number[];

    constructor(readonly file: string, readonly text: string, readonly lang: Lang) {
        const lexed = lex(text, lang);
        this.tokens = lexed.tokens;
        this.masked = lexed.masked;
        this.pairs = bracketPairs(lexed.tokens);
        this.lines = text.split('\n');
        let at = 0;
        this.starts = this.lines.map(line => {
            const start = at;
            at += line.length + 1;
            return start;
        });
    }

    /** The line, from 1, an offset is on. */
    lineAt(offset: number): number {
        return firstAfter(this.starts, offset, start => start);
    }

    lineStart(line: number): number {
        return this.starts[line - 1] ?? this.text.length + 1; // as if the last line ended like the others
    }

    /** The tokens that start in [from, to). */
    between(from: number, to: number): Token[] {
        return this.tokens.slice(firstAfter(this.tokens, from - 1, t => t.start), firstAfter(this.tokens, to - 1, t => t.start));
    }

    /** Past the bracket that closes the one at `open`; the end of the text when none does. */
    past(open: number): number {
        const close = this.pairs.get(open);
        return close === undefined ? this.text.length : close + 1;
    }

    entry(found: Declaration): PatternEntry {
        const line = this.lineAt(found.start);
        const { body } = found;
        const entry = createPatternEntry({
            type: found.type,
            name: found.name,
            file: this.file,
            line,
            endLine: this.lineAt(Math.max(found.start, found.end - 1)),
            signature: found.signature.replace(/\s+/g, ' ').trim(),
            description: found.description ?? docAbove(this.lines, line),
            keywords: extractKeywords(found.name),
            content: this.text.slice(found.start, found.end),
            exported: found.exported,
            ...(found.container ? { container: found.container } : {}),
            ...(body ? fingerprint(this.between(body.from, body.to), { name: found.name, params: body.params, lang: this.lang, ...(body.locals ? { locals: body.locals } : {}) }) : {}),
        });
        this.found.set(entry, found);
        return entry;
    }
}

/** How many of the sorted `items` are at or before `value`. */
function firstAfter<T>(items: T[], value: number, of: (item: T) => number): number {
    let low = 0;
    let high = items.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (of(items[mid]) <= value) low = mid + 1;
        else high = mid;
    }
    return low;
}

/** Annotations, attributes and decorators, which stand between a declaration and its comment. */
const ANNOTATION = /^(@|#\[|\[\w)/;
const COMMENT_LINE = /^(\/\/+!?|#+(?!\[)|\/?\*+\/?)/;
/** A doc comment's own tags and a linter's switches: the description ends where they start. */
const DOC_TAG = /^(@\w|:nodoc:|rubocop:|eslint|noinspection)/;

/** The comment right above line `line` (from 1), as one text without its marks; '' when there is none. */
function docAbove(lines: string[], line: number): string {
    let i = line - 2;
    while (i >= 0 && ANNOTATION.test(lines[i].trim())) i--;
    const block = !!lines[i]?.trim().endsWith('*/');
    const starts = (text: string) => text.startsWith('/*');
    const ends = (text: string) => !COMMENT_LINE.test(text) || text.startsWith('*');
    const said: string[] = [];
    for (; i >= 0; i--) {
        const text = lines[i].trim();
        if (!block && ends(text)) break;
        said.unshift(text.replace(/\*\/$/, '').replace(COMMENT_LINE, '').trim());
        if (block && starts(text)) break;
    }
    const end = said.findIndex(text => DOC_TAG.test(text));
    return (end < 0 ? said : said.slice(0, end)).filter(Boolean).join(' ');
}
