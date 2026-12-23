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

/** Code without its comments, and with every string emptied: a word in either is not a use of it. */
export function codeOnly(text, lang) {
    if (lang === 'py') return emptied(text, /("""|''')[\s\S]*?\1|[fFrRbB]?"(?:\\.|[^"\\\n])*"|[fFrRbB]?'(?:\\.|[^'\\\n])*'|#.*$/gm, '#');
    return emptied(text, /\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/gm, '/');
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
