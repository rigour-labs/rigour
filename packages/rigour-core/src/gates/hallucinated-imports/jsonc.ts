/**
 * JSON with comments and trailing commas, as tsconfig files allow. Comments and commas are dropped only outside
 * strings: `"@scope/*"` and `"src/**\/*.ts"` hold a `/*` and a `*\/` that are text, not a comment.
 */
export function parseJsonc(raw: string): any | null {
    // A UTF-8 byte order mark (Windows editors write one) is not JSON.
    const text = raw.replace(/^\uFEFF/, '');
    try {
        return JSON.parse(text);
    } catch {
        try {
            return JSON.parse(withoutTrailingCommas(withoutComments(text)));
        } catch {
            return null;
        }
    }
}

/** The text with every `//` and `/* *\/` comment outside a string removed; a line comment keeps its newline. */
function withoutComments(text: string): string {
    let out = '';
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        if (c === '"') {
            const end = stringEnd(text, i);
            out += text.slice(i, end);
            i = end;
        } else if (c === '/' && text[i + 1] === '/') {
            const newline = text.indexOf('\n', i);
            i = newline < 0 ? text.length : newline;
        } else if (c === '/' && text[i + 1] === '*') {
            const close = text.indexOf('*/', i + 2);
            i = close < 0 ? text.length : close + 2;
        } else {
            out += c;
            i++;
        }
    }
    return out;
}

const CLOSES = /\s*[}\]]/y;

/** The text with every comma that only precedes a closing `}` or `]` (outside a string) removed. */
function withoutTrailingCommas(text: string): string {
    let out = '';
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        if (c === '"') {
            const end = stringEnd(text, i);
            out += text.slice(i, end);
            i = end;
            continue;
        }
        CLOSES.lastIndex = i + 1;
        if (c === ',' && CLOSES.test(text)) {
            i++;
            continue;
        }
        out += c;
        i++;
    }
    return out;
}

/** The index just past the string that opens at `start`, escapes included; the end of the text when it never closes. */
function stringEnd(text: string, start: number): number {
    let i = start + 1;
    while (i < text.length) {
        if (text[i] === '\\') i += 2;
        else if (text[i] === '"') return i + 1;
        else i++;
    }
    return text.length;
}
