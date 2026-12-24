/**
 * What the names a file declares outside its functions stand for: an import, a constant, a function, a class and what
 * is in it. Two bodies that read alike do different things when one's `LIMIT` is 10 and the other's is 100
 * (same-meaning.ts). Read from the tokens, so in any language the index reads.
 */
import path from 'path';
import type { Token } from './code-lexer.js';
import { meaningful, plain } from './fingerprint.js';
import type { Declaration, SourceText } from './source-text.js';
import type { PatternEntry } from './types.js';

export interface Meaning {
    /** Equal for two names that stand for the same, as far as their own files say. */
    is: string;
    /** The code it was declared with, whose names count too. */
    uses: Token[];
}

const DECLARING = new Set(['const', 'let', 'var', 'val', 'static', 'readonly', 'private', 'public', 'protected', 'final']);
const IMPORTING = new Set(['import', 'from', 'use', 'using']);
/** Runs once for each object, so what it gives a field is what the field is. */
const CONSTRUCTOR = /^(?:__init__|__construct|initialize)$/;
const JOINS = /^(?:\.|::|\\)$/;
/** After one of these a line that breaks goes on; before one it does too. */
const GOES_ON = /^(?:[=+\-*/%&|<>?:,.({[!~^]|=>|->|\|\||&&|\?\.|::|[=!<>]=.?)$/;
const COMES_AFTER = /^(?:[+\-*/%&|<>?:.)\]}=]|\|\||&&|\?\.|::|[=!<>]=.?)$/;

/** The names of a file's top level, and of its classes as `Class.name`. `headOf`: a function's parameters and result, told apart from their names. */
export function moduleNames(source: SourceText, headOf: (found: Declaration) => string): Map<string, Meaning> {
    const names = new Map<string, Meaning>();
    const add = (name: string, meaning: Meaning) => { if (!names.has(name)) names.set(name, meaning); };
    imported(source, add);
    const found = [...source.found].map(([entry, declaration]) => ({ entry, declaration }));
    for (const { entry, declaration } of found) {
        if (entry.type === 'constant') continue; // read below, value and all
        add(entry.container ? `${entry.container}.${entry.name}` : entry.name, declared(source, entry, declaration, headOf));
    }
    const bodies = found.flatMap(({ entry, declaration: { body, start, end } }) => (body && !CONSTRUCTOR.test(entry.name) ? [{ start, end }] : []));
    const classes = found.filter(({ entry, declaration }) => !declaration.body && entry.type !== 'constant').map(({ entry, declaration }) => ({ ...declaration, name: entry.name }));
    assigned(source, bodies, (name, at, value, given) => {
        const inside = classes.filter(c => c.start < at && at < c.end).pop();
        const key = inside ? `${inside.name}.${name}` : name;
        // What a constructor gives a field is what it is, not what it was declared with.
        if (given) names.delete(key);
        add(key, { is: textOf(source, value), uses: value });
    });
    return names;
}

function declared(source: SourceText, entry: PatternEntry, found: Declaration, headOf: (found: Declaration) => string): Meaning {
    const uses = source.between(found.start, found.end);
    return { is: entry.shapeHash ? `${entry.shapeHash} ${headOf(found)}` : textOf(source, uses.filter(t => !/^(?:export|default|public|pub)$/.test(t.text))), uses };
}

/** Code as text, however it is laid out; a path relative to its own file is read from the repository. */
function textOf({ file, lang }: SourceText, tokens: Token[]): string {
    return meaningful(tokens, lang).filter(t => t.kind !== 'line').map(t => (lang === 'js' && t.kind === 'string' ? moduleAt(file, plain(t).slice(1)) : plain(t))).join(' ');
}

/** A module as one name for it, whichever file asks: `../zod` in two folders is two modules. */
function moduleAt(file: string, module: string): string {
    return /^\.{1,2}(?:\/|$)/.test(module) ? path.posix.join(path.posix.dirname(file), module).replace(/\.[cm]?[jt]sx?$/, '').replace(/\/index$/, '') : module;
}

/** Each name given a value outside every function: at the top, in a class, or by its constructor. */
function assigned(source: SourceText, bodies: Array<{ start: number; end: number }>, add: (name: string, at: number, value: Token[], given?: boolean) => void): void {
    const { tokens, lang } = source;
    const open: string[] = [];
    for (let i = 0; i < tokens.length; i++) {
        const { text, kind, start } = tokens[i];
        const body = bodies.find(b => b.start <= start && start < b.end);
        if (body) {
            while (i + 1 < tokens.length && tokens[i + 1].start < body.end) i++;
            continue;
        }
        if (kind === 'punct' && /^[([{]$/.test(text)) {
            const taken = lang === 'js' && text === '{' && DECLARING.has(tokens[i - 1]?.text ?? '') ? unpacked(source, i) : undefined;
            for (const { name, value } of taken ?? []) add(name, start, value);
            open.push(text);
        } else if (kind === 'punct' && /^[)\]}]$/.test(text)) open.pop();
        const given = /^(?:this|self)$/.test(tokens[i - 2]?.text ?? '');
        if (kind !== 'word' || (JOINS.test(tokens[i - 1]?.text ?? '') && !given) || !open.every(o => o === '{' || (o === '(' && lang === 'go'))) continue;
        const next = tokens[i + 1]?.text ?? '';
        const before = tokens[i - 1];
        if (next === '=' || next === ':=' || (next === ':' && (DECLARING.has(before?.text ?? '') || (lang === 'python' && (!before || before.kind === 'line'))))) {
            const value = tokens.slice(i + 1, statementEnd(source, i + 1, next === ':'));
            if (value.some(t => /^:?=$/.test(t.text))) add(text.replace(/^\$/, ''), start, value, given);
        }
    }
}

/** `const { a, b: c } = require('x')`: each name, with where it comes from. */
function unpacked(source: SourceText, brace: number): Array<{ name: string; value: Token[] }> {
    const { tokens } = source;
    const close = tokens.findIndex((t, i) => i > brace && t.start === source.pairs.get(tokens[brace].start));
    if (close < 0 || tokens[close + 1]?.text !== '=') return [];
    const value = tokens.slice(close + 1, statementEnd(source, close + 1));
    return tokens.slice(brace + 1, close).flatMap((t, n, inside) => (t.kind === 'word' && inside[n + 1]?.text !== ':' ? [{ name: t.text, value: [inside[n - 1]?.text === ':' ? inside[n - 2] : t, ...value] }] : []));
}

/** Where the statement that `from` is in ends: at its `;`, at the bracket it is in, or at a line end that ends it; at a comma too, unless one may be in its type. */
function statementEnd({ tokens, text, lang }: SourceText, from: number, typed = false): number {
    let depth = 0;
    for (let i = from; i < tokens.length; i++) {
        const t = tokens[i];
        if (/^[([{]$/.test(t.text) && t.kind === 'punct') depth++;
        else if (/^[)\]}]$/.test(t.text) && t.kind === 'punct' && --depth < 0) return i;
        if (depth > 0) continue;
        if (t.kind === 'line' || (t.kind === 'punct' && (t.text === ';' || (t.text === ',' && !typed)))) return i;
        const next = tokens[i + 1];
        const goesOn = (t.kind === 'punct' && GOES_ON.test(t.text)) || (next?.kind === 'punct' && COMES_AFTER.test(next.text));
        if (lang !== 'python' && next && !goesOn && text.slice(t.end, next.start).includes('\n')) return i + 1;
    }
    return tokens.length;
}

type Add = (name: string, meaning: Meaning) => void;

function imported(source: SourceText, add: Add): void {
    const { tokens, lang } = source;
    let depth = 0;
    for (let i = 0; i < tokens.length; i++) {
        if (tokens[i].text === '{') depth++;
        else if (tokens[i].text === '}') depth--;
        if (depth || tokens[i].kind !== 'word' || !IMPORTING.has(tokens[i].text) || JOINS.test(tokens[i - 1]?.text ?? '')) continue;
        const end = lang === 'js' ? tokens.findIndex((t, n) => n > i && t.kind === 'string') : statementEnd(source, i);
        if (end < 0) return;
        const said = tokens.slice(i + 1, end);
        if (lang === 'js') fromJs(said, moduleAt(source.file, plain(tokens[end]).slice(1)), add);
        else if (lang === 'python') fromPython(source.file, tokens[i].text, pythonNames(source, i), add);
        else if (lang === 'go') fromGo(tokens.slice(i + 1, tokens[i + 1]?.text === '(' ? tokens.findIndex((t, n) => n > i && t.text === ')') : end), add);
        else fromPath(source.file, said, add);
        i = end;
    }
}

/** `import a, { b as c, type D } from 'm'`. The default and a name of its own are one thing: `import db` and `import { db }`. */
function fromJs(said: Token[], module: string, add: Add): void {
    const words = said.filter(t => t.text !== 'type' && t.text !== 'from');
    words.forEach((t, n) => {
        if (t.kind !== 'word' || t.text === 'as' || words[n + 1]?.text === 'as') return;
        const original = words[n - 1]?.text === 'as' ? words[n - 2].text : t.text;
        add(t.text, { is: `${module}#${original === 'default' ? t.text : original}`, uses: [] });
    });
}

/** A Python import's tokens, over the lines of its brackets. */
function pythonNames({ tokens }: SourceText, from: number): Token[] {
    const end = tokens.findIndex((t, n) => n > from && t.kind === 'line');
    return tokens.slice(from + 1, end < 0 ? tokens.length : end);
}

function fromPython(file: string, word: string, said: Token[], add: Add): void {
    const names = word === 'from' ? said.slice(said.findIndex(t => t.text === 'import') + 1) : said;
    const from = word === 'from' ? said.slice(0, said.length - names.length - 1).map(t => t.text).join('') : '';
    const dots = /^\.*/.exec(from)![0].length;
    const module = dots ? `${path.posix.join(path.posix.dirname(file), ...Array<string>(dots - 1).fill('..'))}:${from.slice(dots)}` : from;
    names.forEach((t, n) => {
        if (t.kind !== 'word' || t.text === 'as' || names[n + 1]?.text === 'as' || names[n - 1]?.text === '.') return;
        const original = names[n - 1]?.text === 'as' ? names[n - 2].text : t.text;
        add(t.text, { is: `${module}#${original}`, uses: [] });
    });
}

/** `alias "a/b/name"`. */
function fromGo(said: Token[], add: Add): void {
    said.forEach((t, n) => {
        if (t.kind !== 'string') return;
        const module = plain(t).slice(1);
        const alias = said[n - 1]?.kind === 'word' ? said[n - 1].text : undefined;
        add(alias ?? module.replace(/\/v\d+$/, '').replace(/^.*\//, ''), { is: module, uses: [] });
    });
}

/** `a.b.Name`, `A\B\{C, D as E}`, `super::name`: the last word of each path. */
function fromPath(file: string, said: Token[], add: Add): void {
    const here = /^(?:super|self)$/.test(said[0]?.text ?? '') ? `${path.posix.dirname(file)}:` : '';
    const group = said.findIndex(t => t.text === '{');
    const stem = said.slice(0, group < 0 ? Math.max(0, said.map(t => t.text).join(' ').split(' as ')[0].split(' ').length - 1) : group).map(t => t.text).join('');
    said.forEach((t, n) => {
        if (t.kind !== 'word' || t.text === 'as' || said[n + 1]?.text === 'as' || JOINS.test(said[n + 1]?.text ?? '')) return;
        const original = said[n - 1]?.text === 'as' ? said[n - 2].text : t.text;
        add(t.text, { is: `${here}${stem}${original}`, uses: [] });
    });
}
