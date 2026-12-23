/**
 * Python and Ruby, as the pattern index reads them: functions, classes (and Ruby's modules) and their methods. Both are
 * read by their lines and indentation, which the languages require or every formatter keeps.
 */
import { topLevel } from './indexer-lang.js';
import { SourceText } from './source-text.js';
import type { PatternEntry, PatternType } from './types.js';

interface Block { name: string; indent: number; to: number; exported: boolean; kind: 'class' | 'function' }

export function extractPythonPatterns(source: SourceText, minNameLength: number): PatternEntry[] {
    const found: PatternEntry[] = [];
    let around: Block[] = [];
    for (const m of source.masked.matchAll(/^([ \t]*)(?:(class)[ \t]+(\w+)|(?:async[ \t]+)?def[ \t]+(\w+))|^([A-Z][A-Z0-9_]*)[ \t]*(?::[^=\n]+)?=(?!=)/gm)) {
        const name = m[3] ?? m[4] ?? m[5];
        const said = name.length >= minNameLength && !/^__\w+__$/.test(name); // Python calls `__x__` itself
        if (m[5]) {
            if (said) found.push(constant(source, name, m.index));
            continue;
        }
        const start = m.index + m[1].length;
        const colon = headerEnd(source, m.index + m[0].length);
        if (colon === undefined) continue;
        around = around.filter(b => m.index < b.to && b.indent < m[1].length);
        const owner = around[around.length - 1];
        const block: Block = { name, indent: m[1].length, to: pythonEnd(source, start, m[1].length, colon), exported: !name.startsWith('_') && (owner?.exported ?? true), kind: m[2] ? 'class' : 'function' };
        // A function inside a function is its own business; `@overload` promises a function written further down.
        if (said && !around.some(b => b.kind === 'function') && !overloaded(source, start)) found.push(pythonEntry(source, block, { start, colon, owner }));
        around.push(block);
    }
    return found;
}

function pythonEntry(source: SourceText, { name, to: end, exported, kind }: Block, { start, colon, owner }: { start: number; colon: number; owner?: Block }): PatternEntry {
    const { masked, text } = source;
    const declared = { name, start, end, exported, signature: text.slice(start, colon), description: docstring(source, colon + 1), ...(owner ? { container: owner.name } : {}) };
    if (kind === 'class') return source.entry({ ...declared, type: pythonClassType(name) });
    const open = masked.indexOf('(', start);
    return source.entry({ ...declared, type: owner ? 'method' : pythonFunctionType(name), body: { from: colon + 1, to: end, params: pythonParams(masked.slice(open + 1, source.past(open) - 1)) } });
}

function constant(source: SourceText, name: string, start: number): PatternEntry {
    return source.entry({ type: 'constant', name, start, end: source.lineStart(source.lineAt(start) + 1) - 1, signature: `${name} = ...`, exported: true, description: '' });
}

/** The colon that ends a `def` or `class` line, which may run over several lines inside its brackets. */
function headerEnd(source: SourceText, from: number): number | undefined {
    for (let at = from; at < source.masked.length; at++) {
        const c = source.masked[at];
        if (c === ':') return at;
        if (c === '(' || c === '[') at = source.past(at) - 1;
        else if (c === '\n') return undefined;
    }
    return undefined;
}

/** Where an indented block ends: the first line of code that is no deeper than the line that opened it. */
function pythonEnd(source: SourceText, start: number, indent: number, colon: number): number {
    const first = source.lineAt(colon);
    let last = first;
    for (let line = first + 1; line <= source.lines.length; line++) {
        const from = source.lineStart(line);
        const code = source.masked.slice(from, source.lineStart(line + 1)).search(/\S/);
        if (code < 0) continue;
        const inBracket = source.masked[from + code] && /[)\]}]/.test(source.masked[from + code]);
        if (code <= indent && !inBracket) break;
        last = line;
    }
    return Math.max(start + 1, source.lineStart(last + 1) - 1);
}

function overloaded(source: SourceText, start: number): boolean {
    for (let line = source.lineAt(start) - 1; line > 0 && /^\s*@/.test(source.lines[line - 1]); line--) if (/@(\w+\.)?overload\b/.test(source.lines[line - 1])) return true;
    return false;
}

function docstring(source: SourceText, from: number): string {
    const [first, next] = source.between(from, from + 400).filter(t => t.kind !== 'line');
    if (first?.kind !== 'string' || (next && source.lineAt(next.start) === source.lineAt(first.end))) return '';
    return first.text.replace(/^\w*("""|'''|"|')/, '').replace(/("""|'''|"|')$/, '').replace(/\n\s*\n[\s\S]*$/, '');
}

function pythonParams(list: string): string[] {
    return topLevel(list).map(p => /^\s*\*{0,2}(\w+)/.exec(p)?.[1]).filter((p): p is string => !!p);
}

function pythonClassType(name: string): PatternType {
    if (name.endsWith('Error') || name.endsWith('Exception')) return 'error';
    if (name.endsWith('Model')) return 'model';
    if (name.endsWith('Schema')) return 'schema';
    return 'class';
}

function pythonFunctionType(name: string): PatternType {
    if (name.includes('middleware')) return 'middleware';
    if (name.includes('handler')) return 'handler';
    return 'function';
}

const RUBY_LINE = /^([ \t]*)(?:(class|module)[ \t]+(?!<<)([\w:]+)|class[ \t]*<<[ \t]*self|((?:private|protected|public|module_function|memoize)[ \t]+)?def[ \t]+(self\.|\w+\.)?([A-Za-z_]\w*[?!]?=?)|(private|protected|public)[ \t]*$)/gm;

export function extractRubyPatterns(source: SourceText, minNameLength: number): PatternEntry[] {
    const found: PatternEntry[] = [];
    let around: RubyBlock[] = [];
    const types: RubyBlock[] = [];
    for (const m of source.masked.matchAll(RUBY_LINE)) {
        around = around.filter(b => m.index < b.to);
        const owner = around[around.length - 1];
        if (m[7]) {
            if (owner) owner.hidden = m[7] !== 'public';
        } else if (!m[6]) {
            const block = rubyType(source, m, owner);
            if (!block) continue;
            around.push(block);
            if (block.entry) types.push(block);
        } else {
            if (owner) owner.holds.methods++;
            // A constructor is its class.
            if (m[6].replace(/=$/, '').length >= minNameLength && m[6] !== 'initialize') found.push(rubyMethod(source, m, owner));
        }
    }
    // A module that only holds other modules is their namespace, written again in every file under it.
    return [...types.filter(t => t.holds.methods || !t.holds.types).map(t => t.entry!), ...found].sort((a, b) => a.line - b.line);
}

/** `class Name < Base`, `module Name`; and `class << self`, which is more of the class around it. */
function rubyType(source: SourceText, m: RegExpExecArray, owner: RubyBlock | undefined): RubyBlock | undefined {
    const name = m[3]?.split('::').pop() ?? owner?.name;
    if (!name) return undefined;
    const indent = m[1].length;
    const start = m.index + indent;
    const to = rubyEnd(source, start, indent, m.index + m[0].length);
    const block = { name, indent, to, exported: true, hidden: false, kind: 'class' as const, holds: { types: 0, methods: 0 } };
    if (!m[3]) return block;
    if (owner) owner.holds.types++;
    const type = /(Error|Exception)$/.test(name) ? 'error' : 'class';
    return { ...block, entry: source.entry({ type, name, start, end: to, signature: source.text.slice(start, lineEnd(source.text, start)), exported: true }) };
}

function rubyMethod(source: SourceText, m: RegExpExecArray, owner: RubyBlock | undefined): PatternEntry {
    const { masked, text } = source;
    const start = m.index + m[1].length;
    const header = m.index + m[0].length;
    const end = rubyEnd(source, start, m[1].length, header);
    const parens = /^[ \t]*\(/.exec(masked.slice(header, header + 40));
    const open = parens ? header + parens[0].length - 1 : undefined;
    const from = open === undefined ? lineEnd(masked, header) : source.past(open);
    const params = open === undefined ? masked.slice(header, from).replace(/;.*$/, '') : masked.slice(open + 1, from - 1);
    const hidden = m[4] ? /^(private|protected)/.test(m[4]) : !!owner?.hidden && !m[5]; // `private` never covers `def self.x`
    return source.entry({
        type: owner ? 'method' : 'function', name: m[6], start, end, signature: text.slice(start, from), exported: !hidden,
        ...(owner ? { container: owner.name } : {}),
        body: { from, to: Math.max(from, end - 3), params: topLevel(params).map(p => /(\w+)/.exec(p)?.[1]).filter((p): p is string => !!p) },
    });
}

/** A class or module while its lines are read: whether `private` was said, and what it holds of its own. */
interface RubyBlock extends Block { hidden: boolean; holds: { types: number; methods: number }; entry?: PatternEntry }

/** Where a Ruby block ends: the `end` indented as the line that opened it, or that line when it holds the whole of it. */
function rubyEnd(source: SourceText, start: number, indent: number, header: number): number {
    const { masked } = source;
    const first = lineEnd(masked, start);
    const rest = masked.slice(header, first);
    if (/;[^\n]*\bend\b/.test(rest) || /^\s*(\([^)]*\))?\s*=(?![=~>])/.test(rest)) return first;
    for (let line = source.lineAt(start) + 1; line <= source.lines.length; line++) {
        const from = source.lineStart(line);
        const code = masked.slice(from, source.lineStart(line + 1));
        const at = code.search(/\S/);
        if (at < 0 || at > indent) continue;
        const closes = at === indent && /^end\b/.exec(code.slice(at));
        if (closes) return from + at + 3;
        if (/^(rescue|ensure|else|\)|\}|\])/.test(code.slice(at))) continue;
        return from; // indented by no rule this reads: the block is taken to end here
    }
    return masked.length;
}

function lineEnd(text: string, from: number): number {
    const at = text.indexOf('\n', from);
    return at < 0 ? text.length : at;
}
