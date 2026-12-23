/**
 * The names a body declares for itself (variables, loop and block parameters), read from its tokens by each language's
 * ways of declaring one. Only used to number them when two bodies are compared: a name missed here keeps its text, so
 * a copy with that variable renamed is not found, and nothing is ever matched wrongly.
 */
import type { Lang, Token } from './code-lexer.js';

type Finder = (t: Token[], i: number, found: Set<string>) => void;

const NOT_A_TYPE = new Set(['return', 'new', 'throw', 'else', 'case', 'await', 'yield', 'in', 'is', 'as', 'instanceof', 'goto', 'break', 'continue', 'default', 'typeof', 'out', 'ref', 'package', 'import', 'using', 'do']);
const PATTERN = new Set([',', '(', ')', '*', '[', ']', '{', '}', '&', 'mut', 'ref']);

export function localNames(tokens: Token[], lang: Lang): Set<string> {
    const found = new Set<string>();
    const finder = FINDERS[lang];
    if (finder) for (let i = 0; i < tokens.length; i++) finder(tokens, i, found);
    return found;
}

/** Whether the word at `i` names a field, a keyword argument or a label, not a variable of the same name. */
export function isKey(t: Token[], i: number, brackets: string[], lang: Lang): boolean {
    const before = t[i - 1]?.text;
    const inside = brackets[brackets.length - 1];
    const opens = before === ',' || before === '(' || before === '{' || before === '[';
    if (!opens || !inside) return false;
    if (lang === 'python') return inside === '(' && t[i + 1]?.text === '=';
    if (t[i + 1]?.text !== ':') return false;
    return lang === 'csharp' ? inside === '(' : lang === 'ruby' || inside === '{';
}

const text = (t: Token[], i: number) => t[i]?.text ?? '';
const isWord = (t: Token[], i: number) => t[i]?.kind === 'word';

/** The words of a pattern that starts at `i` (`a`, `(a, b)`, `*rest`), up to the first token that is no part of one. */
function pattern(t: Token[], i: number, found: Set<string>): number {
    let at = i;
    const names: string[] = [];
    for (; at < t.length && (isWord(t, at) || PATTERN.has(text(t, at))); at++) {
        if (PATTERN.has(text(t, at))) continue;
        if (isWord(t, at + 1) && !PATTERN.has(text(t, at + 1))) break; // `x in`, `x int`: the name, then a word
        names.push(text(t, at));
    }
    if (isWord(t, at) && !PATTERN.has(text(t, at))) names.push(text(t, at++));
    for (const name of names) found.add(name);
    return at;
}

/** The comma-separated names that end just before `i` (`value, err :=`). */
function chainBefore(t: Token[], i: number, found: Set<string>): void {
    for (let at = i - 1; at >= 0 && isWord(t, at); at -= 2) {
        if (text(t, at - 1) === '.') return;
        found.add(text(t, at));
        if (text(t, at - 1) !== ',') return;
    }
}

const after = (words: string[]): Finder => (t, i, found) => {
    if (isWord(t, i) && words.includes(text(t, i)) && text(t, i - 1) !== '.') pattern(t, i + 1, found);
};

const python: Finder = (t, i, found) => {
    after(['for', 'as'])(t, i, found);
    if (text(t, i) === 'lambda') wordsUntil(t, i + 1, ':', found);
    if (text(t, i) === ':=') chainBefore(t, i, found);
    if (i === 0 || t[i].kind === 'line') assigned(t, t[i].kind === 'line' ? i + 1 : i, found);
};

/** What a Python statement assigns: `a = ...`, `a, b = ...`, `a: int = ...`. */
function assigned(t: Token[], start: number, found: Set<string>): void {
    if (/^[.[]$/.test(text(t, start + 1))) return;
    const names = new Set<string>();
    const next = text(t, pattern(t, start, names));
    if (next === '=' || (names.size === 1 && next === ':' && !PYTHON_BLOCK.has(text(t, start)))) for (const name of names) found.add(name);
}
const PYTHON_BLOCK = new Set(['else', 'try', 'finally', 'lambda']);

/** Every word up to a closing token: a lambda's or a block's parameters. */
function wordsUntil(t: Token[], from: number, close: string, found: Set<string>): void {
    for (let at = from; at < t.length && text(t, at) !== close; at++) if (isWord(t, at)) found.add(text(t, at));
}

const ruby: Finder = (t, i, found) => {
    if (/^(=|\|\|=)$/.test(text(t, i)) && isWord(t, i - 1)) chainBefore(t, i, found);
    if (text(t, i) === '=>' && isWord(t, i + 1) && /^[a-z_]/.test(text(t, i + 1)) && t.slice(Math.max(0, i - 6), i).some(p => p.text === 'rescue')) found.add(text(t, i + 1));
    if (text(t, i) === '|' && /^(\{|do)$/.test(text(t, i - 1))) wordsUntil(t, i + 1, '|', found);
    after(['for'])(t, i, found);
};

const php: Finder = (t, i, found) => {
    if (isWord(t, i) && text(t, i).startsWith('$') && text(t, i) !== '$this') found.add(text(t, i));
};

/** `Type name =`, `for (Type name :`, `catch (Type name)`, and a lambda's parameters. */
const typed = (arrow: string): Finder => (t, i, found) => {
    if (text(t, i) === arrow) lambdaParams(t, i, found);
    if (isWord(t, i) && afterType(t[i - 1]) && (/^(=|:|in)$/.test(text(t, i + 1)) || caught(t, i))) found.add(text(t, i));
};

const caught = (t: Token[], i: number) => text(t, i + 1) === ')' && t.slice(Math.max(0, i - 4), i).some(p => p.text === 'catch');
const afterType = (t: Token | undefined) => !!t && (t.kind === 'word' ? !NOT_A_TYPE.has(t.text) : /^[>\]?]$/.test(t.text));

/** The parameters before a lambda's arrow at `i`: `x ->`, `(a, b) ->`. */
function lambdaParams(t: Token[], i: number, found: Set<string>): void {
    if (isWord(t, i - 1)) found.add(text(t, i - 1));
    if (text(t, i - 1) !== ')') return;
    for (let at = i - 2; at >= 0 && text(t, at) !== '('; at--) if (isWord(t, at) && /^[,)]$/.test(text(t, at + 1))) found.add(text(t, at));
}

const go: Finder = (t, i, found) => {
    if (text(t, i) === ':=') chainBefore(t, i, found);
    after(['var', 'const'])(t, i, found);
    if (text(t, i) === 'func' && text(t, i + 1) === '(') for (let at = i + 2; at < t.length && text(t, at) !== ')'; at++) if (isWord(t, at) && /^[(,]$/.test(text(t, at - 1))) found.add(text(t, at));
};

const rust: Finder = (t, i, found) => {
    after(['let', 'for'])(t, i, found);
    if (text(t, i) === '|' && /^[(,={]|move$/.test(text(t, i - 1))) wordsUntil(t, i + 1, '|', found);
};

const kotlin: Finder = (t, i, found) => {
    after(['val', 'var'])(t, i, found);
    if (text(t, i) === 'for' && text(t, i + 1) === '(') pattern(t, i + 2, found);
    if (text(t, i) === 'catch' && isWord(t, i + 2)) found.add(text(t, i + 2));
    if (text(t, i) === '->') chainBefore(t, i, found);
};

const FINDERS: Partial<Record<Lang, Finder>> = { python, ruby, php, go, rust, kotlin, java: typed('->'), csharp: typed('=>') };
