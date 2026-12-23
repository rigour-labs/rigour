/**
 * Source text as tokens, for the languages the index reads without a parser of their own. It knows just enough of each
 * (comments, strings, heredocs, regular expressions) that a declaration is never found inside a string or a comment,
 * a brace is matched to its own, and two bodies can be compared as code instead of as text.
 */

export type Lang = 'js' | 'python' | 'go' | 'rust' | 'java' | 'kotlin' | 'csharp' | 'ruby' | 'php';

export interface Token {
    /** `line` ends a statement in Python, where a line break and its indentation are part of the code. */
    kind: 'word' | 'number' | 'string' | 'punct' | 'line';
    text: string;
    start: number;
    end: number;
}

export interface Lexed {
    tokens: Token[];
    /** The text with comments and strings blanked, every character and line where it was. */
    masked: string;
}

const WORD = /[A-Za-z_$@\u0080-\uffff][\w$\u0080-\uffff]*/y;
const RUBY_WORD = /@{0,2}[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*(?:[?!](?![=~]))?|\$(?:\w+|[^\s\w])/y;
const NUMBER = /\d\w*(?:\.\d\w*)?/y;
const PUNCT = /=>|->|:=|::|\?\.|\|\|=?|&&=?|<=>|[=!<>]==?|[-+*/%&|^]=|[\s\S]/y;
const LINE_COMMENT = /\/\/[^\n]*/y;
const BLOCK_COMMENT = /\/\*[\s\S]*?(?:\*\/|$)/y;
const HASH_COMMENT = /#[^\n]*/y;
const PHP_HASH_COMMENT = /#(?!\[)[^\n]*/y;
const RUBY_BLOCK_COMMENT = /=begin\b[\s\S]*?(?:\n=end[^\n]*|$)/y;
const PLAIN_STRING = /'(?:\\[\s\S]|[^'\\\n])*'?|"(?:\\[\s\S]|[^"\\\n])*"?/y;
const LONG_STRING = /'(?:\\[\s\S]|[^'\\])*'?/y;
const TRIPLE_STRING = /"""[\s\S]*?(?:"""|$)/y;
const PYTHON_STRING = /[rbfuRBFU]{0,2}(?:"""(?:\\[\s\S]|[^\\])*?(?:"""|$)|'''(?:\\[\s\S]|[^\\])*?(?:'''|$)|'(?:\\[\s\S]|[^'\\\n])*'?|"(?:\\[\s\S]|[^"\\\n])*"?)/y;
const VERBATIM_STRING = /\$?@\$?"(?:""|[^"])*"?|\$"(?:\\.|[^"\\\n])*"?/y;
const RUST_STRING = /b?r(#*)"[\s\S]*?"\1|b?"(?:\\[\s\S]|[^"\\])*"?|b?'(?:\\[^']*|[^'\\\n])'/y;
const SHELL_STRING = /`[^`\n]*`/y;
const RAW_STRING = /`[^`]*`?/y;
const REGEX = /\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/y;
const RUBY_HEREDOC = /<<[~-]?(["'`]?)([A-Z_][A-Za-z0-9_]*)\1/y;
const PHP_HEREDOC = /<<<\s*(["']?)(\w+)\1/y;
const RUBY_REGEX = /\/(?:\\[\s\S]|[^/\\])+\/[a-z]*/y;
const RUBY_PERCENT = /%([wWiIqQrsx]?)([[({<|!/])/y;
const CLOSER: Record<string, string> = { '[': ']', '(': ')', '{': '}', '<': '>' };
/** Words a value cannot end with, so a `/` after one starts a regular expression. */
const BEFORE_REGEX = new Set(['return', 'typeof', 'case', 'in', 'of', 'when', 'if', 'unless', 'and', 'or', 'not', 'elsif', 'while', 'until']);

type Reader = (at: number, state: State) => number;

interface State {
    text: string;
    tokens: Token[];
    /** Heredocs named on the current line, whose text starts on the next. */
    heredocs: string[];
}

const by = (pattern: RegExp) => (at: number, { text }: State): number => {
    pattern.lastIndex = at;
    return pattern.test(text) ? pattern.lastIndex : at;
};

/** A string that holds code (`${...}`, `#{...}`): it ends at its own quote, not at one inside the code. */
const interpolated = (quote: string, open: string): Reader => (at, { text }) => (text[at] === quote ? closeOf(text, at + 1, quote, open) : at);

function closeOf(text: string, from: number, quote: string, open: string): number {
    let i = from;
    while (i < text.length) {
        if (text[i] === '\\') i += 2;
        else if (text[i] === quote) return i + 1;
        else if (text.startsWith(open, i)) i = codeEnd(text, i + open.length, open);
        else i++;
    }
    return text.length;
}

/** Past the `}` that closes the code a string holds, over the braces and strings inside it. */
function codeEnd(text: string, from: number, open: string): number {
    let depth = 1;
    let i = from;
    while (i < text.length && depth > 0) {
        const c = text[i];
        if (c === '\\') i++;
        else if (c === '{') depth++;
        else if (c === '}') depth--;
        else if ((c === '"' || c === "'" || c === '`') && text[i - 1] !== '$') {
            i = closeOf(text, i + 1, c, open);
            continue;
        }
        i++;
    }
    return i;
}

/** Whether the text so far ends where a value may start: there `/` opens a regular expression, elsewhere it divides. */
function valueMayStart({ tokens, text }: State, at: number): boolean {
    const last = tokens[tokens.length - 1];
    if (!last) return true;
    if (last.text === ':' && last.end === at) return false; // Ruby's `:/` and `:%` are names
    if (last.kind === 'word') return BEFORE_REGEX.has(last.text) || (RUBYISH.has(last.text) && last.end < at && !/\s/.test(text[at + 1] ?? ' '));
    return last.kind === 'punct' && !/^([)\]}]|<)$/.test(last.text); // `</div>` closes a tag
}

/** Methods Ruby calls without parentheses on a regular expression. */
const RUBYISH = new Set(['match', 'gsub', 'sub', 'split', 'scan', 'grep', 'assert_match', 'assert_no_match']);

const regex = (pattern: RegExp): Reader => (at, state) => (state.text[at] === '/' && valueMayStart(state, at) ? by(pattern)(at, state) : at);

const heredoc = (pattern: RegExp): Reader => (at, state) => {
    pattern.lastIndex = at;
    const m = pattern.exec(state.text);
    if (!m) return at;
    state.heredocs.push(m[2]);
    return pattern.lastIndex;
};

const percent: Reader = (at, state) => {
    RUBY_PERCENT.lastIndex = at;
    const m = RUBY_PERCENT.exec(state.text);
    if (!m || (!m[1] && !valueMayStart(state, at))) return at; // `a %(b)` is a remainder; `%w(b)` never is
    const close = CLOSER[m[2]] ?? m[2];
    let depth = 1;
    let i = RUBY_PERCENT.lastIndex;
    for (; i < state.text.length && depth > 0; i++) {
        if (state.text[i] === '\\') i++;
        else if (state.text[i] === close) depth--;
        else if (state.text[i] === m[2]) depth++;
    }
    return i;
};

const SLASHED = [by(LINE_COMMENT), by(BLOCK_COMMENT)];

const COMMENTS: Record<Lang, Reader[]> = {
    js: SLASHED, go: SLASHED, rust: SLASHED, java: SLASHED, kotlin: SLASHED, csharp: SLASHED,
    python: [by(HASH_COMMENT)],
    ruby: [by(HASH_COMMENT), (at, state) => (at === 0 || state.text[at - 1] === '\n' ? by(RUBY_BLOCK_COMMENT)(at, state) : at)],
    php: [...SLASHED, by(PHP_HASH_COMMENT)],
};

const STRINGS: Record<Lang, Reader[]> = {
    js: [by(PLAIN_STRING), interpolated('`', '${'), regex(REGEX)],
    go: [by(PLAIN_STRING), by(RAW_STRING)],
    rust: [by(RUST_STRING)],
    java: [by(TRIPLE_STRING), by(PLAIN_STRING)],
    kotlin: [by(TRIPLE_STRING), interpolated('"', '${'), by(PLAIN_STRING)],
    csharp: [by(TRIPLE_STRING), by(VERBATIM_STRING), by(PLAIN_STRING)],
    python: [by(PYTHON_STRING)],
    ruby: [interpolated('"', '#{'), by(SHELL_STRING), by(LONG_STRING), heredoc(RUBY_HEREDOC), percent, regex(RUBY_REGEX)],
    php: [heredoc(PHP_HEREDOC), interpolated('"', '{$'), by(LONG_STRING)],
};

export function lex(text: string, lang: Lang): Lexed {
    return new Lexer(text, lang).run();
}

class Lexer {
    private state: State;
    private masked: string[] = [];
    private at = 0;
    private words: Reader;
    private lines: PythonLines | undefined;

    constructor(private text: string, private lang: Lang) {
        this.state = { text, tokens: [], heredocs: [] };
        this.words = by(lang === 'ruby' ? RUBY_WORD : WORD);
        this.lines = lang === 'python' ? new PythonLines(this.state) : undefined;
    }

    run(): Lexed {
        if (this.lang === 'php') this.skip(phpFrom(this.text, 0));
        while (this.at < this.text.length) {
            const c = this.text[this.at];
            if (c === '\n') this.newline();
            else if (c === ' ' || c === '\t' || c === '\r') this.skip(this.at + 1);
            else if (this.lang === 'php' && this.text.startsWith('?>', this.at)) this.skip(phpFrom(this.text, this.at + 2));
            else this.code();
        }
        return { tokens: this.state.tokens, masked: this.masked.join('') };
    }

    /** What is no code, up to `end`: blanked, so everything after stays where it was. */
    private skip(end: number): void {
        this.masked.push(blank(this.text.slice(this.at, end)));
        this.at = end;
    }

    private newline(): void {
        this.skip(this.at + 1);
        if (this.state.heredocs.length) this.skip(heredocsEnd(this.state, this.at));
        this.lines?.newline(this.at);
    }

    private code(): void {
        const comment = this.first(COMMENTS[this.lang]);
        if (comment > this.at) return this.skip(comment);
        this.lines?.code(this.at);
        const string = this.first(STRINGS[this.lang]);
        if (string > this.at) return this.take('string', string);
        const word = this.words(this.at, this.state);
        if (word > this.at) return this.take('word', word);
        const number = numbers(this.at, this.state);
        if (number > this.at) return this.take('number', number);
        this.take('punct', punct(this.at, this.state));
    }

    private first(readers: Reader[]): number {
        for (const read of readers) {
            const end = read(this.at, this.state);
            if (end > this.at) return end;
        }
        return this.at;
    }

    private take(kind: Token['kind'], end: number): void {
        const text = this.text.slice(this.at, end);
        this.state.tokens.push({ kind, text, start: this.at, end });
        this.masked.push(kind === 'string' ? blank(text) : text);
        this.at = end;
    }
}

const numbers = by(NUMBER);
const punct = by(PUNCT);
const blank = (text: string) => text.replace(/[^\n]/g, ' ');

/** Where PHP code starts at or after `at`: what is outside `<?php ... ?>` is the page's text. */
function phpFrom(text: string, at: number): number {
    const open = /<\?(?:php\b|=)/g;
    open.lastIndex = at;
    return open.test(text) ? open.lastIndex : text.length;
}

/** Past the text of the heredocs the last line named, each ending at its own word alone on a line. */
function heredocsEnd(state: State, from: number): number {
    let at = from;
    for (const word of state.heredocs.splice(0)) {
        const close = new RegExp(`^[ \\t]*${word}\\b`, 'gm');
        close.lastIndex = at;
        const m = close.exec(state.text);
        if (!m) return at;
        state.tokens.push({ kind: 'string', text: state.text.slice(at, m.index), start: at, end: m.index });
        at = close.lastIndex;
    }
    return at;
}

/** Python's statements: a `line` token before each new one, holding how it is indented against the one before. */
class PythonLines {
    private indents = [0];
    private lineStart = 0;
    private fresh = false;

    constructor(private state: State) {}

    newline(at: number): void {
        this.lineStart = at;
        this.fresh = true;
    }

    /** Called before each token: the first of a line outside any bracket starts a statement. */
    code(at: number): void {
        const last = this.state.tokens[this.state.tokens.length - 1];
        this.track(last);
        if (!this.fresh) return;
        this.fresh = false;
        if (this.depth > 0 || !last || last.kind === 'line') return;
        const indent = at - this.lineStart;
        let text = '=';
        if (indent > this.indents[this.indents.length - 1]) {
            this.indents.push(indent);
            text = '>';
        } else {
            while (indent < this.indents[this.indents.length - 1]) {
                this.indents.pop();
                text = text === '=' ? '<' : `${text}<`;
            }
        }
        this.state.tokens.push({ kind: 'line', text, start: at, end: at });
    }

    private depth = 0;
    private seen: Token | undefined;

    private track(last: Token | undefined): void {
        if (!last || last === this.seen) return;
        this.seen = last;
        if (last.kind !== 'punct') return;
        if (/^[([{]$/.test(last.text)) this.depth++;
        else if (/^[)\]}]$/.test(last.text)) this.depth = Math.max(0, this.depth - 1);
    }
}

/** Where each opening bracket closes: the offset of its partner, for every pair in the text. */
export function bracketPairs(tokens: Token[]): Map<number, number> {
    const pairs = new Map<number, number>();
    const open: Token[] = [];
    for (const t of tokens) {
        if (t.kind !== 'punct') continue;
        if (t.text === '(' || t.text === '[' || t.text === '{') open.push(t);
        else if (t.text === ')' || t.text === ']' || t.text === '}') {
            // A stray closer, or one of another kind, closes nothing: the pairs around it still hold.
            const at = open.map(o => CLOSER[o.text]).lastIndexOf(t.text);
            if (at < 0) continue;
            pairs.set(open[at].start, t.start);
            open.length = at;
        }
    }
    return pairs;
}
