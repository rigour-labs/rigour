/**
 * Java, Kotlin, C# and PHP, as the pattern index reads them: classes and their methods, and Kotlin's and PHP's own
 * functions. Read from the tokens: a declaration is a name, its parameters and then a body, which no call is.
 */
import type { Token } from './code-lexer.js';
import { topLevel } from './indexer-lang.js';
import { SourceText } from './source-text.js';
import type { PatternEntry, PatternType } from './types.js';

const TYPE_WORDS = new Set(['class', 'interface', 'enum', 'record', 'object', 'trait', 'struct']);
const MODIFIERS = new Set(['public', 'private', 'protected', 'internal', 'static', 'final', 'abstract', 'sealed', 'data', 'open', 'override', 'inline', 'suspend', 'operator', 'infix', 'tailrec', 'async', 'virtual', 'partial', 'readonly', 'synchronized', 'native', 'default', 'strictfp', 'extern', 'unsafe', 'new', 'inner', 'value', 'annotation', 'companion', 'enum', 'const', 'external', 'non']);
/** Words that stand before a call or a block, never before the name of a method. */
const NOT_A_TYPE = new Set(['new', 'return', 'throw', 'else', 'await', 'yield', 'case', 'in', 'is', 'as', 'not', 'and', 'or', 'do', 'when', 'where', 'instanceof']);
const NOT_A_NAME = new Set(['if', 'for', 'while', 'switch', 'catch', 'synchronized', 'using', 'lock', 'fixed', 'foreach', 'when', 'try', 'function', 'fn', 'fun', 'match', 'super', 'this', 'base', 'throws']);

/** What the methods of a class without a name are listed under. */
const NAMELESS = '(anonymous)';

interface TypeBlock { name: string; from: number; to: number; exported: boolean }

export function extractBracePatterns(source: SourceText): PatternEntry[] {
    const types: TypeBlock[] = [];
    const found: PatternEntry[] = [];
    const { tokens } = source;
    for (let i = 0; i < tokens.length; i++) {
        if (tokens[i].kind !== 'word') continue;
        const entry = TYPE_WORDS.has(tokens[i].text) ? typeAt(source, i, types) : undefined;
        if (entry) found.push(entry);
        const nameless = tokens[i].text === 'new' ? namelessClass(source, i) : undefined;
        if (nameless !== undefined) types.push({ name: NAMELESS, from: nameless, to: source.past(nameless), exported: false });
    }
    // Types first: a method's class is the innermost one around it.
    for (let i = 0; i < tokens.length; i++) {
        const at = nameOfFunction(source, i);
        const entry = at === undefined ? undefined : functionAt(source, i, at, types);
        if (entry) found.push(entry);
    }
    return found.sort((a, b) => a.line - b.line);
}

function typeAt(source: SourceText, i: number, types: TypeBlock[]): PatternEntry | undefined {
    const { tokens } = source;
    const word = tokens[i].text;
    const name = tokens[i + 1];
    if (name?.kind !== 'word' || TYPE_WORDS.has(name.text) || /^(\.|::|->|\?\.)$/.test(tokens[i - 1]?.text ?? '') || /^(extends|implements|by)$/.test(name.text)) return undefined;
    // `record` and the like are plain names where nothing that follows one declares it.
    if ((word === 'record' || word === 'object' || word === 'enum') && !/^[({<:;]$|^(implements|extends|where)$/.test(tokens[i + 2]?.text ?? ';') && source.lineAt(tokens[i + 2].start) === source.lineAt(name.start)) return undefined;
    const open = blockAfter(source, i + 2);
    const start = lineOf(source, tokens[i]);
    const header = modifiersBefore(tokens, i);
    const exported = visible(source, header);
    const end = open === undefined ? name.end : source.past(open);
    if (open !== undefined) types.push({ name: name.text, from: open, to: end, exported });
    return source.entry({ type: typeKind(word, name.text), name: name.text, start, end, signature: source.text.slice(start, open ?? name.end), exported });
}

/** The body of a class written where it is made: `new Runnable() {`, `new class extends Migration {`. */
function namelessClass(source: SourceText, i: number): number | undefined {
    const { tokens, lang } = source;
    if (lang === 'php') return tokens[i + 1]?.text === 'class' ? blockAfter(source, i + 2) : undefined;
    const open = tokens.slice(i + 1, i + 12).find(t => !/^(\w+|[.<>,?])$/.test(t.text));
    if (open?.text !== '(') return undefined;
    const past = source.past(open.start);
    const next = source.masked.slice(past).search(/\S/);
    return source.masked[past + next] === '{' ? past + next : undefined;
}

function typeKind(word: string, name: string): PatternType {
    if (word === 'interface' || word === 'enum') return word;
    return /(Error|Exception)$/.test(name) ? 'error' : 'class';
}

/** The `{` that opens a type's body, over its constructor and what it extends; undefined when it has none. */
function blockAfter(source: SourceText, from: number): number | undefined {
    const { tokens } = source;
    for (let i = from; i < tokens.length; i++) {
        const { text, start } = tokens[i];
        if (text === '{') return start;
        const listed = /^[:,]$/.test(tokens[i - 1].text); // `where T : class, new()`
        if (/^[;}]$|^@|^(fun|val)$/.test(text) || (!listed && (MODIFIERS.has(text) || TYPE_WORDS.has(text)))) return undefined;
        if (text === '(') {
            const past = source.past(start);
            while (i + 1 < tokens.length && tokens[i + 1].start < past) i++;
        }
    }
    return undefined;
}

/** The index of the function's name when a declaration may be named at `i`: `fun name(`, `function name(`, `Type name(`. */
function nameOfFunction({ tokens, lang }: SourceText, i: number): number | undefined {
    const t = tokens[i];
    if (t.kind !== 'word') return undefined;
    if (lang === 'php') return t.text === 'function' ? phpName(tokens, i) : undefined;
    if (lang === 'kotlin') return t.text === 'fun' ? kotlinName(tokens, i) : undefined;
    if (tokens[lang === 'csharp' ? pastGenerics(tokens, i + 1) : i + 1]?.text !== '(') return undefined;
    return !NOT_A_NAME.has(t.text) && !t.text.startsWith('@') && isTypeEnd(tokens[i - 1]) ? i : undefined;
}

/** Whether a Java or C# result type, or a modifier, may end at a token: what stands before a method's name and before no call. */
function isTypeEnd(t: Token | undefined): boolean {
    if (t?.kind === 'word') return !NOT_A_TYPE.has(t.text) && !t.text.startsWith('@');
    return !!t && /^[>\]?]$/.test(t.text);
}

/** `function &name(`; undefined for a function without a name. */
function phpName(tokens: Token[], i: number): number | undefined {
    const at = tokens[i + 1]?.text === '&' ? i + 2 : i + 1;
    return tokens[at]?.kind === 'word' && tokens[at + 1]?.text === '(' ? at : undefined;
}

/** Over `<T, U>`, when there is one at `i`. */
function pastGenerics(tokens: Token[], i: number): number {
    if (tokens[i]?.text !== '<') return i;
    let depth = 0;
    for (let at = i; at < tokens.length && at < i + 40; at++) {
        if (tokens[at].text === '<') depth++;
        else if (tokens[at].text === '>' && --depth === 0) return at + 1;
    }
    return i;
}

/** `fun <T> List<T>.name(`: the last word before the parameters. */
function kotlinName(tokens: Token[], i: number): number | undefined {
    for (let at = i + 1; at < tokens.length && at < i + 40; at++) {
        if (tokens[at].text === '(') return tokens[at - 1].kind === 'word' && at - 1 > i ? at - 1 : undefined;
        if (tokens[at].text === '{' || tokens[at].text === ';') return undefined;
    }
    return undefined;
}

function functionAt(source: SourceText, i: number, at: number, types: TypeBlock[]): PatternEntry | undefined {
    const { tokens, text } = source;
    const name = tokens[at].text;
    const paren = pastGenerics(tokens, at + 1);
    if (!tokens[paren]) return undefined;
    const open = tokens[paren].start;
    const body = bodyAfter(source, source.past(open));
    if (!body) return undefined;
    const first = source.lang === 'java' || source.lang === 'csharp' ? firstOf(tokens, i) : i - modifiersBefore(tokens, i).length;
    const owner = types.filter(t => open > t.from && open < t.to).sort((a, b) => b.from - a.from)[0];
    if (owner?.name === name || /^__[a-z]/i.test(name)) return undefined; // a constructor is its class; PHP calls `__x` itself
    const exported = visible(source, tokens.slice(first, i).map(t => t.text)) && (owner?.exported ?? true);
    return source.entry({
        type: owner ? 'method' : 'function', name, start: tokens[first].start, end: body.end,
        signature: text.slice(tokens[first].start, body.header).replace(/^(?:@\w+(?:\([^()]*\))?\s*)+/, ''), exported,
        ...(owner ? { container: owner.name } : {}),
        body: { from: body.from, to: body.to, params: parameters(source, open) },
    });
}

/** Back over a Java or C# method's result type and modifiers, to the token it starts at. */
function firstOf(tokens: Token[], i: number): number {
    let at = i - 1;
    let depth = 0;
    for (; at >= 0; at--) {
        const t = tokens[at];
        if (t.text === '>' || t.text === ']') depth++;
        else if (t.text === '<' || t.text === '[') depth--;
        else if (depth === 0 && t.kind !== 'word' && !/^(\.|\?|,)$/.test(t.text)) break;
        else if (depth === 0 && t.text.startsWith('@')) break;
    }
    return Math.max(0, Math.min(i, at + 1));
}

/** What runs, after a parameter list ends at `from`: a block, or an expression (`=> x;`, `= x`); undefined for a promise with no code. */
function bodyAfter(source: SourceText, from: number): { header: number; from: number; to: number; end: number } | undefined {
    const { masked, lang } = source;
    const arrow = lang === 'kotlin' ? '=' : lang === 'csharp' ? '=>' : undefined;
    for (let at = from; at < masked.length; at++) {
        const c = masked[at];
        if (c === '{') return { header: at, from: at + 1, to: source.past(at) - 1, end: source.past(at) };
        if (arrow && masked.startsWith(arrow, at)) {
            const end = expressionEnd(source, at + arrow.length);
            return { header: at, from: at + arrow.length, to: end, end };
        }
        if (';}),.&+'.includes(c)) return undefined; // a promise with no code, or a call that goes on
        if (c === '(' || c === '[') at = source.past(at) - 1;
    }
    return undefined;
}

/** The end of an expression body: its `;` in C#; in Kotlin the line it ends on, outside any bracket. */
function expressionEnd(source: SourceText, from: number): number {
    const { masked, lang } = source;
    let seen = false;
    for (let at = from; at < masked.length; at++) {
        const c = masked[at];
        if (c === '(' || c === '[' || c === '{') at = source.past(at) - 1;
        else if (c === ';' || c === '}') return at;
        else if (lang === 'kotlin' && c === '\n' && seen && !/^\s*(\.|\?[.:]|&&|\|\||[+*/-] )/.test(masked.slice(at + 1, at + 200))) return at;
        if (/\S/.test(c)) seen = true;
    }
    return masked.length;
}

function parameters(source: SourceText, open: number): string[] {
    const list = topLevel(source.masked.slice(open + 1, source.past(open) - 1));
    const name = source.lang === 'php' ? /(\$\w+)/ : source.lang === 'kotlin' ? /(\w+)\s*:/ : /(\w+)\s*(?:=[\s\S]*)?$/;
    return list.map(p => name.exec(p)?.[1]).filter((p): p is string => !!p);
}

/** The modifiers written before token `i`, nearest last. */
function modifiersBefore(tokens: Token[], i: number): string[] {
    const found: string[] = [];
    for (let at = i - 1; at >= 0 && MODIFIERS.has(tokens[at].text); at--) found.unshift(tokens[at].text);
    return found;
}

/** Whether other files may use it: what Java and C# say is public, and what Kotlin and PHP do not hide. */
function visible({ lang }: SourceText, modifiers: string[]): boolean {
    if (modifiers.includes('private') || modifiers.includes('protected')) return false;
    return lang === 'kotlin' || lang === 'php' || modifiers.includes('public');
}

function lineOf(source: SourceText, token: Token): number {
    const from = source.lineStart(source.lineAt(token.start));
    return from + source.masked.slice(from).search(/\S/);
}
