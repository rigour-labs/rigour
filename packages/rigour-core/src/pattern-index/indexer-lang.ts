/**
 * Go and Rust, as the pattern index reads them: functions, the methods of each type, and the types themselves.
 */
import { SourceText } from './source-text.js';
import type { PatternEntry, PatternType } from './types.js';

export function extractGoPatterns(source: SourceText): PatternEntry[] {
    const { masked, text } = source;
    const found: PatternEntry[] = [];
    for (const m of masked.matchAll(/^func[ \t]+(?:\(([^)]*)\)[ \t]*)?([A-Za-z_]\w*)[ \t]*(?:\[[^\n(]*\])?\(/gm)) {
        const name = m[2];
        const open = m.index + m[0].length - 1;
        const body = goBody(source, source.past(open));
        if (body === undefined) continue; // declared here, written in assembly
        const receiver = m[1]?.replace(/\[.*$/, '').match(/(\w+)\s*$/)?.[1];
        const params = goParams(masked.slice(open + 1, source.past(open) - 1));
        found.push(source.entry({
            type: receiver ? 'method' : 'function', name, start: m.index, end: source.past(body),
            signature: text.slice(m.index, body), exported: /^[A-Z]/.test(name),
            ...(receiver ? { container: receiver } : {}),
            body: { from: body + 1, to: source.past(body) - 1, params: [...goParams(m[1] ?? ''), ...params] },
        }));
    }
    for (const m of masked.matchAll(/^type[ \t]+([A-Za-z_]\w*)[^\n{]*?\b(struct|interface)\b[ \t]*\{/gm)) {
        found.push(source.entry({
            type: m[2] as PatternType, name: m[1], start: m.index, end: source.past(m.index + m[0].length - 1),
            signature: `type ${m[1]} ${m[2]}`, exported: /^[A-Z]/.test(m[1]),
        }));
    }
    return found;
}

/** The `{` of a function's body, over a result type that may hold braces of its own (`interface{}`); undefined without one. */
function goBody(source: SourceText, from: number): number | undefined {
    const { masked } = source;
    for (let at = from; at < masked.length; at++) {
        const c = masked[at];
        if (c === '\n') return undefined;
        if (c === '{' && !/\b(interface|struct)\s*$/.test(masked.slice(Math.max(0, at - 12), at))) return at;
        if (c === '(' || c === '[' || c === '{') at = source.past(at) - 1;
    }
    return undefined;
}

/** `a, b int, run func() error`: a, b, run. */
function goParams(list: string): string[] {
    return topLevel(list).map(p => /^\s*(\w+)/.exec(p)?.[1]).filter((p): p is string => !!p && p !== '_');
}

export function extractRustPatterns(source: SourceText): PatternEntry[] {
    const { masked, text } = source;
    const blocks = (pattern: RegExp) => [...masked.matchAll(pattern)].map(m => ({ name: m[1] ?? '', from: m.index, to: source.past(m.index + m[0].length - 1) }));
    const tests = blocks(/^[ \t]*(?:#\[cfg\(test\)\]\s*)mod\s+(\w+)\s*\{/gm);
    const impls = blocks(/^[ \t]*(?:unsafe\s+)?(?:impl|(?:pub\s+)?trait)\b([^{;]*)\{/gm);
    const found: PatternEntry[] = [];
    for (const m of masked.matchAll(/^[ \t]*(pub(?:\([^)]*\))?\s+)?(?:(?:const|async|unsafe|default|extern)\s+)*fn\s+(\w+)\s*(?:<[^({]*>)?\s*\(/gm)) {
        const inside = (block: { from: number; to: number }) => m.index > block.from && m.index < block.to;
        if (tests.some(inside)) continue;
        const open = m.index + m[0].length - 1;
        const body = /[{;]/g;
        body.lastIndex = source.past(open);
        const at = body.exec(masked);
        if (!at || at[0] === ';') continue; // a trait's promise, with no code
        const owner = impls.find(inside);
        const params = topLevel(masked.slice(open + 1, source.past(open) - 1)).map(p => /(\w+)\s*:/.exec(p)?.[1]).filter((p): p is string => !!p);
        found.push(source.entry({
            type: owner ? 'method' : 'function', name: m[2], start: m.index + m[0].search(/\S/), end: source.past(at.index),
            signature: text.slice(m.index, at.index), exported: !!m[1],
            ...(owner ? { container: rustOwner(owner.name) } : {}),
            body: { from: at.index + 1, to: source.past(at.index) - 1, params },
        }));
    }
    return found;
}

/** `<T> Display for Money<T>`: Money. */
function rustOwner(header: string): string {
    const plain = header.replace(/<[^<>]*>/g, '').replace(/<[^<>]*>/g, '').replace(/\bwhere\b[\s\S]*$/, '');
    return (plain.split(/\bfor\b/).pop() ?? '').match(/(\w+)/)?.[1] ?? 'impl';
}

/** A parameter list at its own commas, not those inside a type or a default value. */
export function topLevel(list: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let from = 0;
    for (let i = 0; i < list.length; i++) {
        if ('([{<'.includes(list[i])) depth++;
        else if (')]}'.includes(list[i]) || (list[i] === '>' && !/[-=]/.test(list[i - 1] ?? ''))) depth--;
        else if (list[i] === ',' && depth <= 0) {
            parts.push(list.slice(from, i));
            from = i + 1;
        }
    }
    parts.push(list.slice(from));
    return parts.filter(p => p.trim());
}
