/**
 * Whether two versions of a file say the same thing: a formatter's work (layout, quotes, semicolons, trailing commas,
 * arrow and JSX parentheses, the order of imports) and a changed comment are not a correction of what the code does.
 * Read token by token, by what each language family lets a formatter change; a language not known here is compared
 * without its whitespace. Not a parser: where it cannot tell, the two read as different and a person is asked.
 */
import path from 'path';

interface Family {
    line: string[];
    block: boolean;
    /** Quote characters that open a string. */
    quotes: string;
    /** One quote opens a string and the other a name: neither is rewritten as the other. */
    quotesDiffer?: boolean;
    /** Of `quotes`, the one whose string has no escapes and may go over lines. */
    raw?: string;
    /** A semicolon ends a statement, so the last one in a block counts. */
    ends?: boolean;
    /** Indentation says which block a line is in. */
    indent?: boolean;
    js?: boolean;
}

const JS: Family = { line: ['//'], block: true, quotes: '\'"`', js: true };
const C: Family = { line: ['//'], block: true, quotes: '"', ends: true };
const PYTHON: Family = { line: ['#'], block: false, quotes: '\'"', indent: true };
const HASH: Family = { line: ['#'], block: false, quotes: '\'"' };
const YAML: Family = { ...HASH, indent: true };
const CSS: Family = { line: [], block: true, quotes: '\'"' };
const SQL: Family = { line: ['--'], block: true, quotes: '\'"', quotesDiffer: true };
const FAMILIES: Record<string, Family> = {
    ...Object.fromEntries(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte'].map(ext => [ext, JS])),
    ...Object.fromEntries(['.java', '.kt', '.rs', '.c', '.h', '.cc', '.cpp', '.hpp', '.cs', '.swift', '.scala', '.dart'].map(ext => [ext, C])),
    '.go': { ...C, quotes: '"`', raw: '`' },
    '.php': { line: ['//', '#'], block: true, quotes: '\'"' },
    '.py': PYTHON, '.pyi': PYTHON, '.rb': HASH, '.sh': HASH, '.toml': HASH, '.yml': YAML, '.yaml': YAML,
    '.css': CSS, '.scss': { ...CSS, line: ['//'] }, '.less': { ...CSS, line: ['//'] }, '.sql': SQL,
};
const CLOSERS = new Set([')', ']', '}']);
/** What a line may start with and still go on with the one before: the semicolon in front of it separates the two. */
const GOES_ON = /^[([`/+-]/;
const NAME = /^[A-Za-z_$][\w$]*$/;
/** After one of these a `/` opens a regular expression, not a division. */
const BEFORE_REGEX = /^(?:[(,=:[!&|?{};+\-*%~^<>]|return|typeof|case|in|of)$/;

/** Whether `after` differs from `before` only as a formatter or a comment would change it. */
export function sameCode(file: string, before: string, after: string): boolean {
    if (before === after) return true;
    const family = FAMILIES[path.extname(file).toLowerCase()];
    if (!family) return before.replace(/\s+/g, '') === after.replace(/\s+/g, '');
    return normal(before, family) === normal(after, family);
}

function normal(text: string, family: Family): string {
    const read = tokens(text.replace(/\r\n/g, '\n'), family).filter((token, i, all) => !(CLOSERS.has(all[i + 1]) && (token === ',' || (token === ';' && all[i + 1] === '}' && !family.ends))));
    const plain = family.js ? jsOrder(jsPlain(read)) : family === PYTHON ? pythonOrder(read) : read;
    return plain.join('\u0001');
}

/** A string as a formatter may rewrite it: its quotes unified where they mean the same, and what was escaped only for them. */
function plainString(raw: string, quote: string): string {
    const inner = raw.slice(quote.length, raw.endsWith(quote) && raw.length >= 2 * quote.length ? -quote.length : undefined);
    if (quote === '`' || quote === '"""' || quote === "'''") return `${quote === "'''" ? '"""' : quote}${inner}`;
    const unescaped = inner.replace(/\\(['"])/g, '$1');
    // In shells, Ruby and PHP a double-quoted string is expanded and a single-quoted one is not.
    return /[$\\#]/.test(unescaped) ? `${quote}${unescaped}` : `"${unescaped}`;
}

/** The end of the string that opens at `at`: past its closing quote, or the end of its line when it never closes. */
function stringEnd(text: string, at: number, quote: string, raw = false): number {
    for (let i = at + quote.length; i < text.length; i++) {
        if (text[i] === '\\' && !raw) i++;
        else if (text.startsWith(quote, i)) return i + quote.length;
        else if (text[i] === '\n' && quote.length === 1 && quote !== '`') return i;
    }
    return text.length;
}

function regexEnd(text: string, at: number): number {
    let inClass = false;
    for (let i = at + 1; i < text.length && text[i] !== '\n'; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === '[') inClass = true;
        else if (text[i] === ']') inClass = false;
        else if (text[i] === '/' && !inClass) return i + 1;
    }
    return at + 1;
}

/**
 * The end of the comment at `at`, or undefined when none starts there. A `#` counts only after a space or at a line's
 * start, and a `//` not in an address (`https://`, CSS's `url(//…)`).
 */
function commentEnd(text: string, at: number, family: Family): number | undefined {
    if (family.block && text.startsWith('/*', at)) {
        const close = text.indexOf('*/', at + 2);
        return close === -1 ? text.length : close + 2;
    }
    const opens = family.line.some(mark => text.startsWith(mark, at) && (mark === '#' ? at === 0 || /\s/.test(text[at - 1]) : mark !== '//' || !/(?::|\burl\()$/.test(text.slice(Math.max(0, at - 4), at))));
    if (!opens) return undefined;
    const end = text.indexOf('\n', at);
    return end === -1 ? text.length : end;
}

/** The token that starts at `at`, a string in its plain form. `before`: the one before it, which tells a regex from a division. */
function tokenAt(text: string, at: number, family: Family, before: string): { token: string; end: number } {
    const ch = text[at];
    if (family.quotes.includes(ch)) {
        // Python's, and the text blocks of Java, Kotlin, Swift, Scala and C#.
        const quote = (family === PYTHON || (family.ends && ch === '"')) && text.startsWith(ch.repeat(3), at) ? ch.repeat(3) : ch;
        const end = stringEnd(text, at, quote, quote === family.raw);
        return { token: family.quotesDiffer ? text.slice(at, end) : plainString(text.slice(at, end), quote), end };
    }
    let end = at + 1;
    if (/[\w$]/.test(ch)) end = at + /^[\w$]+/.exec(text.slice(at, at + 400))![0].length;
    else if (family.js && ch === '/' && BEFORE_REGEX.test(before)) end = regexEnd(text, at);
    return { token: text.slice(at, end), end };
}

function tokens(text: string, family: Family): string[] {
    const out: string[] = [];
    const indents = [0];
    let depth = 0;
    let lineStart = 0;
    let fresh = true;
    for (let i = 0; i < text.length;) {
        const ch = text[i];
        if (ch === '\n') { fresh = true; lineStart = ++i; continue; }
        if (/\s/.test(ch) || (ch === '\\' && text[i + 1] === '\n')) { i += ch === '\\' ? 2 : 1; continue; }
        const comment = commentEnd(text, i, family);
        if (comment !== undefined) { i = comment; continue; }
        if (family.indent && fresh && depth === 0) out.push(indentOf(indents, i - lineStart));
        fresh = false;
        const { token, end } = tokenAt(text, i, family, out.at(-1) ?? '(');
        if ('([{'.includes(ch)) depth++;
        else if (CLOSERS.has(ch)) depth = Math.max(0, depth - 1);
        out.push(token);
        i = end;
    }
    return out;
}

/** The block a line is in, as a level: four spaces, two or a tab all read the same. */
function indentOf(indents: number[], width: number): string {
    while (indents.length > 1 && width < indents.at(-1)!) indents.pop();
    if (width > indents.at(-1)!) indents.push(width);
    return `\n${indents.length - 1}`;
}

/** The index of the bracket that closes the one at `open`. */
function closing(read: string[], open: number): number {
    for (let i = open, depth = 0; i < read.length; i++) {
        if ('([{'.includes(read[i])) depth++;
        else if (CLOSERS.has(read[i]) && --depth === 0) return i;
    }
    return -1;
}

/** JavaScript without what its formatters add or drop: semicolons, `(x) =>`, parentheses around JSX, quotes around a plain key. */
function jsPlain(read: string[]): string[] {
    const drop = new Set<number>();
    const parens: boolean[] = [];
    read.forEach((token, i) => {
        if (token === '(') {
            const end = read[i + 1] === '<' || (NAME.test(read[i + 1] ?? '') && read[i + 2] === ')' && read[i + 3] === '=' && read[i + 4] === '>') ? closing(read, i) : -1;
            if (end > 0) drop.add(i).add(end);
            parens.push(read[i - 1] === 'for');
        } else if (token === ')') parens.pop();
        else if (token === '{') parens.push(false);
        else if (token === '}') parens.pop();
        else if (token === ';' && !parens.at(-1) && !GOES_ON.test(read[i + 1] ?? '')) drop.add(i);
    });
    return read.flatMap((token, i) => {
        if (drop.has(i)) return [];
        const key = token.startsWith('"') && read[i + 1] === ':' && (read[i - 1] === '{' || read[i - 1] === ',') ? token.slice(1) : '';
        return [NAME.test(key) ? key : token];
    });
}

/** The names inside each `{ }` or `( )` of an import, sorted: a formatter may order them. */
function sortedNames(statement: string[], open: string, close: string): string {
    const from = statement.indexOf(open);
    const to = statement.lastIndexOf(close);
    if (from === -1 || to < from) return statement.join(' ');
    const names = statement.slice(from + 1, to).join(' ').split(' , ').sort();
    return [...statement.slice(0, from + 1), names.join(' , '), ...statement.slice(to)].join(' ');
}

/** The static imports, sorted, before the rest. */
function jsOrder(read: string[]): string[] {
    const imports: string[] = [];
    const rest: string[] = [];
    for (let i = 0; i < read.length; i++) {
        const module = read[i] === 'import' && read[i + 1] !== '(' && read[i + 1] !== '.' && read[i - 1] !== '.' ? read.findIndex((t, at) => at > i && t.startsWith('"')) : -1;
        if (module === -1 || module - i > 400) rest.push(read[i]);
        else {
            imports.push(sortedNames(read.slice(i, module + 1), '{', '}'));
            i = module;
        }
    }
    return [...imports.sort(), ...rest];
}

/** The imports at the top level, sorted, before the rest; one inside a function or a condition stays where it is. */
function pythonOrder(read: string[]): string[] {
    const lines: string[][] = [];
    for (const token of read) {
        if (token.startsWith('\n')) lines.push([token]);
        else (lines.at(-1) ?? lines[lines.push([]) - 1]).push(token);
    }
    const isImport = (line: string[]) => line[0] === '\n0' && (line[1] === 'import' || line[1] === 'from');
    const named = (line: string[]) => {
        const at = line.indexOf('import');
        const names = line.slice(at + 1).filter(t => t !== '(' && t !== ')').join(' ').split(' , ').sort().join(' , ');
        return line[1] === 'from' ? `${line.slice(1, at + 1).join(' ')} ${names}` : line.slice(1).join(' ');
    };
    return [...lines.filter(isImport).map(named).sort(), ...lines.filter(line => !isImport(line)).flat()];
}
