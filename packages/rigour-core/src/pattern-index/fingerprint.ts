/**
 * What a function's body is, apart from how it is written: two hashes stored with its entry in the index, so a copy is
 * found under any name. `bodyHash` ignores the function's own name, comments, layout, quotes, semicolons and trailing
 * commas; `shapeHash` also numbers its parameters and local variables in the order they appear, so a copy whose
 * variables were renamed still matches. Everything else counts: what it calls, its fields and its literals.
 */
import { createHash } from 'crypto';
import type { Lang, Token } from './code-lexer.js';
import { isKey, localNames } from './local-names.js';

/**
 * The fewest tokens a body needs to say more than code that is alike by nature (a getter, a delegation, a constructor).
 * Of the groups of identical bodies in 12 public projects, 20 of each size read by hand: from 12 to 19 tokens 6 were
 * code worth sharing, from 20 to 24 there were 13, from 25 to 39 there were 17.
 */
const MIN_TOKENS = 25;

/** Code a string holds, by language: names in it are renumbered as anywhere else. */
const INTERPOLATION: Partial<Record<Lang, RegExp>> = {
    js: /\$\{[^}]*\}/g, kotlin: /\$\{[^}]*\}|\$\w+/g, ruby: /#\{[^}]*\}/g, php: /\$\w+/g, python: /\{[^{}]*\}/g, csharp: /\{[^{}]*\}/g,
};

/** Which strings hold code at all: `'${total}'` is six characters in JavaScript, and only a template puts the total there. */
const HOLDS_CODE: Partial<Record<Lang, RegExp>> = { js: /^`/, kotlin: /^"/, ruby: /^"/, php: /^"/, python: /^[a-z]*f/i, csharp: /^@?\$/ };

export interface BodyOf {
    name: string;
    params: string[];
    lang: Lang;
    /** The names it declares, when a parser knows them; read from the tokens otherwise. */
    locals?: Iterable<string>;
}

export function fingerprint(tokens: Token[], of: BodyOf): { bodyHash?: string; shapeHash?: string } {
    const code = meaningful(tokens, of.lang);
    if (code.length < MIN_TOKENS) return {};
    const locals = new Set([...of.params, ...(of.locals ?? localNames(code, of.lang))]);
    const own = new Set(locals);
    const numbers = new Map<string, string>();
    const numbered = (word: string) => {
        const known = numbers.get(word) ?? `$${numbers.size}`;
        numbers.set(word, known);
        return known;
    };
    const head = of.params.map(numbered);
    const interpolation = INTERPOLATION[of.lang];
    const live = (t: Token) => !!interpolation && t.kind === 'string' && !!HOLDS_CODE[of.lang]?.test(t.text) && t.text.search(interpolation) >= 0;
    const words = code.map((t, i) => (t.text === of.name && !own.has(t.text) && callsItself(code, i) ? '@self' : live(t) ? `code:${plain(t)}` : plain(t)));
    const brackets: string[] = [];
    const shape = code.map((t, i) => {
        if (t.kind === 'punct') track(brackets, t.text);
        if (t.kind === 'word' && locals.has(t.text) && !isMember(code, i, of.lang) && !isKey(code, i, brackets, of.lang)) {
            // `{ userId }` is the field and the variable in one word: two bodies that fill different fields are not copies.
            return of.lang === 'js' && isShorthand(code, i, brackets) ? `${t.text}:${numbered(t.text)}` : numbered(t.text);
        }
        if (interpolation && live(t)) return words[i].replace(interpolation, held => held.replace(of.lang === 'php' ? /\$\w+/g : /\w+/g, w => (locals.has(w) ? numbered(w) : w)));
        return words[i];
    });
    return { bodyHash: hash([of.params, words]), shapeHash: hash([head, shape]) };
}

/** The code a string holds (`${rate}`), each piece as it is written; none in a string that is only characters. */
export function codeIn(t: Token, lang: Lang): string[] {
    const interpolation = INTERPOLATION[lang];
    if (t.kind !== 'string' || !interpolation || !HOLDS_CODE[lang]?.test(t.text)) return [];
    return (t.text.match(interpolation) ?? []).map(held => held.replace(/^[$#]?\{|\}$/g, ''));
}

/** The tokens that say something: no semicolon, no trailing comma, no docstring. */
export function meaningful(tokens: Token[], lang: Lang): Token[] {
    const code = tokens.filter((t, i) => {
        if (t.text === ';' && t.kind === 'punct') return false;
        const next = tokens[i + 1]?.text;
        return !(t.text === ',' && (next === ')' || next === ']' || next === '}'));
    });
    if (lang !== 'python') return code;
    const first = code.findIndex(t => t.kind !== 'line');
    return code[first]?.kind === 'string' && (code[first + 1]?.kind ?? 'line') === 'line' ? code.slice(first + 1) : code;
}

/** A string without its quotes, so `'a'` and `"a"` are one; anything else as it is written. */
export function plain(t: Token): string {
    return t.kind === 'string' ? `"${t.text.replace(/\r/g, '').replace(/^(["'`]{1,3})([\s\S]*)\1$/, '$2')}` : t.text;
}

function track(brackets: string[], text: string): void {
    if (text === '(' || text === '[' || text === '{') brackets.push(text);
    else if (text === ')' || text === ']' || text === '}') brackets.pop();
}

/** Whether the word at `i`, the function's own name, calls it: bare or on its own object. `inner.trim()` in a `trim` calls another. */
function callsItself(code: Token[], i: number): boolean {
    if (code[i].kind !== 'word' || code[i + 1]?.text !== '(') return false;
    return !/^(\.|\?\.|::|->)$/.test(code[i - 1]?.text ?? '') || /^(\$?this|self|cls|static)$/.test(code[i - 2]?.text ?? '');
}

const isShorthand = (code: Token[], i: number, brackets: string[]) => brackets[brackets.length - 1] === '{' && /^[{,]$/.test(code[i - 1]?.text ?? '') && /^[,}]$/.test(code[i + 1]?.text ?? '}');

/** Whether the word at `i` belongs to something else: a field after `.`, but not in PHP, where `.` joins strings and a variable is known by its `$`; a Ruby symbol (`:sum`). */
function isMember(code: Token[], i: number, lang: Lang): boolean {
    const before = code[i - 1];
    if (before?.kind !== 'punct' || lang === 'php') return false;
    return /^(\.|\?\.|::)$/.test(before.text) || (lang === 'ruby' && before.text === ':' && before.end === code[i].start);
}

function hash(parts: string[][]): string {
    return createHash('sha256').update(parts.map(p => p.join('\u0001')).join('\u0002')).digest('hex').slice(0, 12);
}
