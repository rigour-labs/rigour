/** New behaviour in Python (new-behaviour.ts), found by its lines and their indentation. */
import type { FileChange, Found, SignalKind } from './new-behaviour.js';
import { pythonConstructs } from './new-construct-python.js';

const indentOf = (line: string): number => line.length - line.trimStart().length;
const LEAVES = /^(?:return\b|raise\b|continue\b|break\b)/;
const LIMIT = /^([A-Za-z_]\w*)\s*(?::\s*\w+\s*)?=\s*[\d_.]+(?:\s*[*+]\s*[\d_.]+)*\s*(?:#.*)?$/;
const LIMIT_NAME = /max|min|limit|timeout|ttl|retr(?:y|ies)|attempts?|delay|interval|threshold|batch|cap|expir/i;
const FLAG = /\bos\.environ\b|\bgetenv\(|\badd_argument\(\s*['"]-|@\w+\.option\(\s*['"]-/;

/** The last line of the block a line opens. */
function blockEnd(lines: string[], at: number): number {
    const indent = indentOf(lines[at - 1]);
    let last = at;
    for (let i = at + 1; i <= lines.length; i++) {
        if (!lines[i - 1].trim()) continue;
        if (indentOf(lines[i - 1]) <= indent && !/^\s*[)\]]/.test(lines[i - 1])) break;
        last = i;
    }
    return last;
}

interface Def { name: string; isClass: boolean; line: number; last: number; isNew: boolean; isPublic: boolean }

/** Every function and class with the lines it covers; a method is public when its name does not start with `_`. */
function definitions(change: FileChange): Def[] {
    return change.lines.flatMap((text, i) => {
        const def = /^\s*(?:async\s+)?(def|class)\s+(\w+)/.exec(text);
        if (!def) return [];
        const line = i + 1;
        const isNew = change.added.has(line) && !change.renamed(line) && !change.took(`${def[1]} ${def[2]}`);
        const outer = indentOf(text) > 4; // a function inside a function is no one's to call
        return [{ name: def[2], isClass: def[1] === 'class', line, last: blockEnd(change.lines, line), isNew, isPublic: !outer && !def[2].startsWith('_') }];
    });
}

function kindOf(change: FileChange, line: number, text: string): { kind: SignalKind; text: string } | undefined {
    const condition = /^(?:if|elif)\b(.*?):\s*(\S.*)?$/.exec(text);
    if (condition) {
        const next = condition[2] || change.lines.slice(line).find(after => after.trim())?.trim() || '';
        return { kind: LEAVES.test(next) ? 'early return' : 'condition', text: text.replace(/^el/, '') };
    }
    if (FLAG.test(text)) return { kind: 'flag', text };
    const limit = LIMIT.exec(text)?.[1];
    return limit && (LIMIT_NAME.test(limit) || /^[A-Z][A-Z0-9_]+$/.test(limit)) ? { kind: 'limit', text } : undefined;
}

export function pythonSignals(change: FileChange): Found[] {
    const defs = definitions(change);
    const found: Found[] = [];
    for (const line of change.added) {
        const raw = change.lines[line - 1] ?? '';
        const at = kindOf(change, line, raw.trim());
        if (!at || change.took(at.text) || change.renamed(line) || /^if __name__\b/.test(at.text)) continue;
        const within = defs.filter(d => d.line <= line && line <= d.last).at(-1);
        found.push({ line, last: at.kind === 'limit' || at.kind === 'flag' ? line : blockEnd(change.lines, line), kind: at.kind, ...(within && !within.isNew ? { within: within.name } : {}) });
    }
    for (const at of pythonConstructs(change, defs, line => blockEnd(change.lines, line))) {
        // A decorator belongs to the function below it.
        const line = /^\s*@/.test(change.lines[at.line - 1]) ? defs.find(d => d.line > at.line && d.isNew)?.line : undefined;
        const within = defs.filter(d => !d.isClass && d.line <= at.line && at.line <= d.last).at(-1);
        const next = line && change.lines.slice(at.line, line - 1).every(text => /^\s*(?:@|#|$)/.test(text)) ? { line, last: line } : {};
        found.push({ ...at, ...next, ...(within && !within.isNew ? { within: within.name } : {}) });
    }
    const made = defs.filter(d => d.isNew && !defs.some(outer => outer.isNew && outer.line < d.line && d.last <= outer.last));
    const inNew = (at: Found) => made.find(d => d.line <= at.line && at.line <= d.last);
    const asOne = made.filter(d => d.isPublic || found.some(at => inNew(at) === d)).map((d): Found => ({ line: d.line, last: d.last, kind: d.isPublic ? 'public function' : 'condition' }));
    return [...found.filter(at => !inNew(at)), ...asOne, ...newDefaults(change, defs)];
}

/** A default given to a parameter of a function that exists: its `def` line changed. */
function newDefaults(change: FileChange, defs: Def[]): Found[] {
    return defs.filter(d => !d.isNew && change.added.has(d.line)).flatMap(d => {
        const given = [...change.lines[d.line - 1].matchAll(/(\w+)\s*(?::[^,=)]+)?=\s*([^,)]+)/g)].filter(m => !/^(?:None|False|""|'')$/.test(m[2].trim()) && !change.took(m[0]));
        return given.length ? [{ line: d.line, last: d.line, kind: 'default' as const, within: d.name }] : [];
    });
}
