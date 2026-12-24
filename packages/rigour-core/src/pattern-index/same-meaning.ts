/**
 * Whether two functions with the same body do the same thing. The hashes that find a copy (fingerprint.ts) say what is
 * written between the braces; what it takes, its defaults and types, and what the names it uses stand for in its own
 * file are compared here, only for the two that matched. Nothing is claimed of a name neither file declares, such as a
 * field set while running or one inherited.
 */
import path from 'path';
import { lex } from './code-lexer.js';
import type { Lang, Token } from './code-lexer.js';
import { codeIn, meaningful, plain } from './fingerprint.js';
import { localNames } from './local-names.js';
import { moduleNames, type Meaning } from './module-names.js';
import type { Declaration, SourceText } from './source-text.js';

export interface FunctionAt {
    source: SourceText;
    found: Declaration;
    /** An edit's piece of a file: a name it does not declare is one its file has, or is about to get. */
    rest?: { source?: SourceText };
}

/** What is said when the parameters or the result are not the same. */
export const TAKES = 'what it takes or returns';

/** Words of a declaration that say who may use it, or how it is written, and nothing of what it does. */
const SAYS_NOTHING = new Set(['export', 'default', 'public', 'private', 'protected', 'internal', 'pub', 'final', 'static', 'override', 'open', 'function', 'const', 'let', 'def', 'func', 'fun', 'fn', '=']);
const OWN = /^(?:\$?this|self|cls|static|Self)$/;
const MEMBER = /^(?:\.|\?\.|::|->)$/;
/** What Go gives every package; any other name a file does not declare is from its own package. */
const GO_KNOWS = new Set(('any append bool break byte cap case chan clear close comparable complex complex128 complex64 const continue copy default defer delete else error fallthrough false float32 float64 for func go goto if imag import int int16 int32 int64 int8 '
    + 'interface iota len make map max min new nil package panic print println range real recover return rune select string struct switch true type uint uint16 uint32 uint64 uint8 uintptr var').split(' '));

/** What of two functions with one body is not the same: names as the first one's file writes them, or TAKES. Empty when they are one function twice. */
export function differences(one: FunctionAt, other: FunctionAt): string[] {
    const { lang } = one.source;
    const names = [new Names(one), new Names(other)] as const;
    const differ = headOf(one.found, lang) === headOf(other.found, lang) ? [] : [TAKES];
    const { start, end, body } = one.found;
    const uses = one.source.between(start, end);
    const locals = new Set([...(body?.params ?? []), ...(body?.locals ?? localNames(uses, lang)), ...(lang === 'go' ? goHeadNames(uses) : [])].map(local => local.replace(/^\$/, '')));
    for (const name of new Set(namesIn(uses, lang))) {
        if (locals.has(name)) continue;
        if (!sameName(name, names, new Set()) || (lang === 'go' && ofItsPackage(name, one, other, names))) differ.push(name.replace(/^this\./, ''));
    }
    return differ;
}

/** What a function takes and gives, with its parameters numbered: two that call them differently are alike. */
function headOf({ signature, name, body }: Declaration, lang: Lang): string {
    const params = new Map((body?.params ?? []).map((param, i) => [param, `$${i}`]));
    const tokens = lex(lang === 'php' ? `<?php ${signature}` : signature, lang).tokens.filter(t => t.kind !== 'line');
    return meaningful(tokens, lang).filter(t => !SAYS_NOTHING.has(t.text) || t.text === '=').map(t => (t.text === name ? '@self' : params.get(t.text) ?? plain(t))).join(' ');
}

/** A file's names as one of its functions sees them: its class's own before the file's. */
class Names {
    private here: Map<string, Meaning>;
    private rest: Map<string, Meaning> | undefined;
    readonly own: string;

    constructor(readonly at: FunctionAt) {
        const { source, rest, found } = at;
        const head = (f: Declaration) => headOf(f, source.lang);
        this.here = moduleNames(source, head);
        this.rest = rest?.source && moduleNames(rest.source, head);
        this.own = found.name;
    }

    of(name: string): Meaning | undefined {
        const member = `${this.at.found.container}.${name.replace(/^this\./, '')}`;
        const keys = name.startsWith('this.') ? [member] : [member, name];
        for (const names of [this.here, this.rest]) for (const key of keys) if (names?.has(key)) return names.get(key);
        return undefined;
    }

    /** Whether it cannot say what a name is, since only a piece of its file was given. */
    get isPart(): boolean {
        return !!this.at.rest;
    }
}

function sameName(name: string, [one, other]: readonly [Names, Names], seen: Set<string>): boolean {
    if (seen.has(name) || [one.own, other.own].includes(name.replace(/^this\./, ''))) return true;
    seen.add(name);
    const [a, b] = [one.of(name), other.of(name)];
    if (!a || !b) return a === b || (!a && one.isPart) || (!b && other.isPart);
    return a.is === b.is && namesIn(a.uses, one.at.source.lang).every(used => sameName(used, [one, other], seen));
}

/** A Go function's receiver and named results: `(l *Ledger)`, `(total int)`. */
const goHeadNames = (tokens: Token[]): string[] => tokens.slice(0, tokens.findIndex(t => t.text === '{')).filter((t, i, head) => t.kind === 'word' && head[i - 1]?.text === '(' && /^(?:[*[]|\w+)$/.test(head[i + 1]?.text ?? '')).map(t => t.text);

/** A Go name neither file declares, in two folders: each package has its own. */
function ofItsPackage(name: string, one: FunctionAt, other: FunctionAt, names: readonly [Names, Names]): boolean {
    if (GO_KNOWS.has(name) || name.startsWith('this.') || names.some(n => n.of(name) || n.own === name)) return false;
    return path.posix.dirname(one.source.file) !== path.posix.dirname(other.source.file);
}

/** The names code uses that something else may declare: no field of another thing, no key. One on its own object is `this.name`. */
function namesIn(tokens: Token[], lang: Lang): string[] {
    return tokens.flatMap((t, i) => {
        if (t.kind === 'string') return codeIn(t, lang).flatMap(code => namesIn(lex(lang === 'php' ? `<?php ${code}` : code, lang).tokens, lang));
        if (t.kind !== 'word') return [];
        const name = t.text.replace(/^\$/, '');
        if (MEMBER.test(tokens[i - 1]?.text ?? '') && !(lang === 'php' && tokens[i - 1].text === '.')) return OWN.test(tokens[i - 2]?.text ?? '') && !MEMBER.test(tokens[i - 3]?.text ?? '') ? [`this.${name}`] : [];
        const isKey = tokens[i + 1]?.text === ':' && /^[{,]$/.test(tokens[i - 1]?.text ?? '');
        return isKey ? [] : [name];
    });
}
