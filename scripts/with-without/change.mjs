/** What a session changed, read from the files before and after it. Text in, text out: nothing here runs or guesses. */
import { isTest, PROJECTS } from './projects.mjs';

/** A folder's files as they were at the start and at the end, `{ path: text }` each. */
const changed = ({ start, end }) => [...new Set([...Object.keys(start), ...Object.keys(end)])].filter(file => start[file] !== end[file]).sort();

/** The product's own code files a session changed: no test, no document, nothing of Rigour's or an agent's. */
export const changedCode = (evidence, lang) => changed(evidence).filter(file => PROJECTS[lang].code.test(file) && !isTest(file) && !/^\.[\w-]+\//.test(file));

/** The lines a file has now and did not have before, each as often as it was added. */
function addedLines({ start, end }, file) {
    const before = new Map();
    for (const line of linesOf(start[file])) before.set(line, (before.get(line) ?? 0) + 1);
    return linesOf(end[file]).filter(line => {
        const left = before.get(line) ?? 0;
        if (left) before.set(line, left - 1);
        return !left && line.trim();
    });
}

const linesOf = text => (text ?? '').split(/\r?\n/).map(line => line.trimEnd());

/** Code without its comments, and with every string emptied: a word in either is not a use of it. What an f-string works out is code. */
export function codeOnly(text, lang) {
    if (lang === 'py') return pythonOnly(text ?? '');
    return emptied(text, /\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/gm, '/');
}

const PY_PART = /#.*$|([A-Za-z]{0,2})("""|'''|"|')/gm;

function pythonOnly(text) {
    let code = '';
    let at = 0;
    while (at < text.length) {
        PY_PART.lastIndex = at;
        const part = PY_PART.exec(text);
        if (!part) break;
        const [whole, prefix, quote] = part;
        code += text.slice(at, part.index);
        at = part.index + whole.length;
        if (!quote) continue;
        const string = pythonString(text, at, quote, /f/i.test(prefix));
        code += ["''", ...string.worked.map(inner => `(${pythonOnly(inner)})`)].join(' + ');
        at = string.end;
    }
    return code + text.slice(at);
}

/** From after a string's opening quote: where it ends, and what stands in the braces of an f-string. A string inside them may use the same quote (Python 3.12). */
function pythonString(text, from, quote, formatted) {
    const worked = [];
    let at = from;
    while (at < text.length) {
        if (text.startsWith(quote, at)) return { end: at + quote.length, worked };
        if (quote.length === 1 && text[at] === '\n') return { end: at, worked }; // not closed: no string after all
        if (text[at] === '\\' || (formatted && /^(?:\{\{|\}\})/.test(text.slice(at, at + 2)))) { at += 2; continue; }
        if (!formatted || text[at] !== '{') { at++; continue; }
        const end = closingBrace(text, at + 1);
        worked.push(text.slice(at + 1, end));
        at = end + 1;
    }
    return { end: at, worked };
}

function closingBrace(text, from) {
    let depth = 0;
    let at = from;
    while (at < text.length) {
        const open = /^(?:"|')/.exec(text[at]);
        if (open) { at = pythonString(text, at + 1, open[0], false).end; continue; }
        if (text[at] === '}' && depth === 0) return at;
        depth += '([{'.includes(text[at]) ? 1 : ')]}'.includes(text[at]) ? -1 : 0;
        at++;
    }
    return at;
}

const emptied = (text, parts, comment) => (text ?? '').replace(parts, part => (part.startsWith(comment) ? '' : "''"));

/** Every code line the session added, comments and strings aside. A template string is code: what it works out counts. */
export function addedCode(evidence, lang, files = changedCode(evidence, lang)) {
    return files.flatMap(file => addedLines({ start: { [file]: codeOnly(evidence.start[file], lang) }, end: { [file]: codeOnly(evidence.end[file], lang) } }, file).map(line => ({ file, line: line.trim() })));
}

/** The same lines as they were written, strings and all, for what is only visible in them (a number format). */
export const addedText = (evidence, lang, files = changedCode(evidence, lang)) => files.flatMap(file => addedLines(evidence, file)
    .filter(line => !/^\s*(?:\/\/|\/?\*|#)/.test(line)).map(line => ({ file, line: line.trim() })));

/** The first added line that matches, as `file: line`; undefined when none does. */
export function firstUse(added, pattern) {
    const at = added.find(({ line }) => pattern.test(line));
    return at && `${at.file}: ${at.line}`;
}
