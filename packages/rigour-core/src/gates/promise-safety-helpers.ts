/**
 * Helper utilities for promise-safety gate.
 * Extracted to keep promise-safety.ts under 500 lines.
 */

export interface PromiseViolation {
    file: string;
    line: number;
    type: 'unhandled-then' | 'unsafe-parse' | 'async-no-await' | 'unsafe-fetch' | 'ignored-error' | 'deadlock-risk' | 'bare-except';
    code: string;
    reason: string;
}

export function extractBraceBody(content: string, startIdx: number): string | null {
    let depth = 1;
    let idx = startIdx;
    while (depth > 0 && idx < content.length) {
        if (content[idx] === '{') depth++;
        if (content[idx] === '}') depth--;
        idx++;
    }
    return depth === 0 ? content.substring(startIdx, idx - 1) : null;
}

export function extractIndentedBody(content: string, startIdx: number): string | null {
    const rest = content.substring(startIdx);
    const lines = rest.split('\n');
    if (lines.length < 2) return null;

    let bodyIndent = -1;
    const bodyLines: string[] = [];

    for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim() === '' || line.trim().startsWith('#')) { bodyLines.push(line); continue; }
        const indent = line.length - line.trimStart().length;
        if (bodyIndent === -1) { bodyIndent = indent; }
        if (indent < bodyIndent) break;
        bodyLines.push(line);
    }
    return bodyLines.join('\n');
}

export function isInsideTryBlock(lines: string[], lineIdx: number): boolean {
    let braceDepth = 0;
    for (let j = lineIdx - 1; j >= Math.max(0, lineIdx - 100); j--) {
        const prevLine = stripStrings(lines[j]);
        for (const ch of prevLine) {
            if (ch === '}') braceDepth++;
            if (ch === '{') braceDepth--;
        }
        if (/\btry\s*\{/.test(prevLine) && braceDepth <= 0) return true;
        if (/\}\s*catch\s*\(/.test(prevLine)) return false;
    }
    return false;
}

export function isInsidePythonTry(lines: string[], lineIdx: number): boolean {
    const lineIndent = lines[lineIdx].length - lines[lineIdx].trimStart().length;
    for (let j = lineIdx - 1; j >= Math.max(0, lineIdx - 100); j--) {
        const trimmed = lines[j].trim();
        if (trimmed === '') continue;
        const indent = lines[j].length - lines[j].trimStart().length;
        if (indent < lineIndent && /^\s*try\s*:/.test(lines[j])) return true;
        if (indent < lineIndent && /^\s*(?:except|finally)\s*/.test(lines[j])) return false;
        if (indent === 0 && /^(?:def|class|async\s+def)\s/.test(trimmed)) break;
    }
    return false;
}

export function isInsideRubyRescue(lines: string[], lineIdx: number): boolean {
    for (let j = lineIdx - 1; j >= Math.max(0, lineIdx - 100); j--) {
        const trimmed = lines[j].trim();
        if (trimmed === 'begin') return true;
        if (/^rescue\b/.test(trimmed)) return false;
        if (/^(?:def|class|module)\s/.test(trimmed)) break;
    }
    return false;
}

export function hasCatchAhead(lines: string[], idx: number): boolean {
    for (let j = idx; j < Math.min(idx + 50, lines.length); j++) {
        if (/\.catch\s*\(/.test(lines[j])) return true;
    }
    return false;
}

export function hasStatusCheckAhead(lines: string[], idx: number): boolean {
    for (let j = idx; j < Math.min(idx + 50, lines.length); j++) {
        if (/\.\s*ok\b/.test(lines[j]) || /\.status(?:Text)?\b/.test(lines[j])) return true;
    }
    return false;
}

export function stripStrings(line: string): string {
    return line.replace(/`[^`]*`/g, '""').replace(/"[^"]*"/g, '""').replace(/'[^']*'/g, '""');
}

/**
 * A Python function body as the function itself runs it: strings (docstrings and other triple-quoted ones included)
 * and comments blanked, and the bodies of functions defined inside it left out (their awaits are their own).
 */
export function ownPythonCode(body: string): string {
    const code = withoutPythonText(body);
    const kept: string[] = [];
    let nested = -1;
    for (const line of code.split('\n')) {
        if (!line.trim()) continue;
        const indent = line.length - line.trimStart().length;
        if (nested >= 0 && indent > nested) continue;
        nested = /^\s*(?:async\s+)?def\s/.test(line) ? indent : -1;
        if (nested < 0) kept.push(line);
    }
    return kept.join('\n');
}

/**
 * Python source with every string's and comment's characters blanked; newlines are kept, so lines keep their
 * indentation. An f-string keeps the code in its `{…}` fields (`f"{await lookup(id)}"` awaits); its text and `{{`/`}}`
 * are blanked.
 */
function withoutPythonText(text: string): string {
    let out = '';
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        if (c === '#') {
            const end = text.indexOf('\n', i);
            i = end < 0 ? text.length : end;
            continue;
        }
        if (c === '"' || c === "'") {
            const literal = pythonString(text, i, /[fF]/.test(stringPrefix(text, i)));
            out += literal.text;
            i = literal.end;
            continue;
        }
        out += c;
        i++;
    }
    return out;
}

/** The letters before a quote that make it a prefixed string (`f`, `rb`, `Rf`…), or '' when they are part of a name. */
function stringPrefix(text: string, quote: number): string {
    let k = quote;
    while (k > 0 && quote - k < 2 && /[rRbBuUfF]/.test(text[k - 1])) k--;
    return k > 0 && /[\w$]/.test(text[k - 1]) ? '' : text.slice(k, quote);
}

/** The string starting at `start` (its quote), blanked, with an f-string's fields kept; `end` is just past it. */
function pythonString(text: string, start: number, formatted: boolean): { text: string; end: number } {
    const quote = text.startsWith(text[start].repeat(3), start) ? text[start].repeat(3) : text[start];
    const blank = (part: string) => part.replace(/[^\n]/g, ' ');
    let out = blank(quote);
    let j = start + quote.length;
    while (j < text.length && !text.startsWith(quote, j) && (quote.length === 3 || text[j] !== '\n')) {
        if (text[j] === '\\') {
            out += blank(text.slice(j, j + 2));
            j += 2;
        } else if (formatted && (text.startsWith('{{', j) || text.startsWith('}}', j))) {
            out += '  ';
            j += 2;
        } else if (formatted && text[j] === '{') {
            const field = formatField(text, j + 1);
            out += ' ' + field.code + (field.end > j + 1 + field.code.length ? ' ' : '');
            j = field.end;
        } else {
            out += blank(text[j]);
            j++;
        }
    }
    const end = Math.min(text.length, j + quote.length);
    return { text: out + blank(text.slice(j, end)), end };
}

/** An f-string field's code from `start` to its closing `}` at depth 0, strings inside it blanked; `end` is past the `}`. */
function formatField(text: string, start: number): { code: string; end: number } {
    let code = '';
    let depth = 0;
    let j = start;
    while (j < text.length) {
        const c = text[j];
        if (c === '"' || c === "'") {
            const inner = pythonString(text, j, /[fF]/.test(stringPrefix(text, j)));
            code += inner.text;
            j = inner.end;
            continue;
        }
        if (c === '}' && depth === 0) return { code, end: j + 1 };
        if (c === '{' || c === '(' || c === '[') depth++;
        if (c === '}' || c === ')' || c === ']') depth--;
        code += c;
        j++;
    }
    return { code, end: j };
}
