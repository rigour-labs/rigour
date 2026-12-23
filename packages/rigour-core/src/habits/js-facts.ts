/**
 * What one JavaScript or TypeScript file shows, read by its lines rather than parsed: thousands of files are read for
 * one answer, and a habit is counted over many, so a rare odd line changes nothing.
 */
import { extensionOf, withoutComments, type SourceFile } from './repo-files.js';

export interface ImportedName {
    /** The name the module exports: `default`, `*`, or a name. */
    name: string;
    /** What this file calls it. */
    local: string;
}

export interface JsImport {
    from: string;
    /** Imported as values; empty when only types are. */
    values: ImportedName[];
    /** The whole statement is `import type`. */
    typeStatement: boolean;
    /** It marks one name as a type: `import { type A, b }`. */
    typeInline: boolean;
}

export interface JsReExport {
    from: string;
    /** `export * from`; else the names, as [exported, original]. */
    all: boolean;
    names: Array<[string, string]>;
}

export interface JsFacts {
    file: string;
    imports: JsImport[];
    reExports: JsReExport[];
    /** The names it declares and exports as values. */
    names: string[];
    /** Whether it exports a default, and a value by name. */
    exportsDefault: boolean;
    exportsNamed: boolean;
    /** The one class it exports, when that is what the file is for. */
    exportsClass: boolean;
    /** The classes it throws, plain `Error` among them. */
    throws: string[];
    components: { functions: number; arrows: number };
    props: { types: number; interfaces: number };
    /** What it uses that no import shows: `console`, `fetch`, `process.env`. */
    globals: string[];
}

const IMPORT = /^[ \t]*import\s+(type\s+(?!from\b))?([^'";]*?)\s*\bfrom\s*['"]([^'"\n]+)['"]/gm;
const REQUIRE = /^[ \t]*(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*require\(\s*['"]([^'"\n]+)['"]\s*\)/gm;
const RE_EXPORT = /^[ \t]*export\s+(?:type\s+)?(\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*['"]([^'"\n]+)['"]/gm;
const NAMED_EXPORT = /^export\s+(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\b|const\b|let\b|var\b|class\b|enum\b)|^export\s*\{(?![^}]*\bas\s+default\b)[^}]*\}\s*;?\s*$/m;
const EXPORTED_NAME = /^export\s+(?:async\s+)?(?:abstract\s+)?(?:function\*?|const|let|class|enum)\s+([\w$]+)/gm;
const DEFAULT_EXPORT = /^export\s+default\b|^export\s*\{[^}]*\bas\s+default\b/m;
const COMPONENT_FUNCTION = /^(?:export\s+)?(?:default\s+)?function\s+[A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*\s*(?:<[^(]*>)?\(/gm;
const COMPONENT_ARROW = /^(?:export\s+)?const\s+[A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*\s*(?::[^=\n]+)?=\s*(?:\([^()]*(?:\([^()]*\)[^()]*)*\)|[a-z]\w*)\s*(?::[^=\n]+)?=>/gm;
const GLOBALS: Array<[string, RegExp]> = [
    ['console', /(?<![\w$.])console\.(?:log|error|warn|info|debug)\(/],
    ['fetch', /(?<![\w$.])(?:await\s+|return\s+|=\s*|\(\s*|window\.|globalThis\.)fetch\(/],
    ['process.env', /(?<![\w$.])process\.env\b/],
];

export function jsFacts({ file, text }: SourceFile): JsFacts {
    const code = withoutComments(text, extensionOf(file));
    const count = (pattern: RegExp) => code.match(pattern)?.length ?? 0;
    return {
        file,
        imports: importsOf(code),
        reExports: [...code.matchAll(RE_EXPORT)].map(m => ({ from: m[2], all: m[1].startsWith('*') && !/\bas\b/.test(m[1]), names: namesIn(m[1]).map(n => [n.local, n.name]) })),
        names: [...code.matchAll(EXPORTED_NAME)].map(m => m[1]),
        exportsDefault: DEFAULT_EXPORT.test(code),
        exportsNamed: NAMED_EXPORT.test(code),
        exportsClass: isForOneClass(code),
        throws: [...new Set([...code.matchAll(/\bthrow\s+new\s+(?:[\w$]+\.)*([A-Z][\w$]*)\s*\(/g)].map(m => m[1]))],
        components: { functions: count(COMPONENT_FUNCTION), arrows: count(COMPONENT_ARROW) },
        props: { types: count(/^(?:export\s+)?type\s+\w*Props\b[^=\n]*=/gm), interfaces: count(/^(?:export\s+)?interface\s+\w*Props\b/gm) },
        globals: GLOBALS.filter(([, use]) => use.test(code)).map(([name]) => name),
    };
}

/** One exported class, by its declaration or as `export default Name`, and no function or value exported beside it. */
function isForOneClass(code: string): boolean {
    const declared = code.match(/^export\s+(?:default\s+)?(?:abstract\s+)?class\s/gm)?.length ?? 0;
    const named = /^export\s+default\s+([A-Z]\w*)\s*;?\s*$/m.exec(code)?.[1];
    const byName = !!named && new RegExp(`^(?:abstract\\s+)?class\\s+${named}\\b`, 'm').test(code);
    return declared + Number(byName) === 1 && !/^export\s+(?:async\s+)?(?:function|const)\b/m.test(code);
}

function importsOf(code: string): JsImport[] {
    const imports = [...code.matchAll(IMPORT)].map(m => {
        const typeStatement = !!m[1];
        return {
            from: m[3],
            values: typeStatement ? [] : namesIn(m[2]),
            typeStatement,
            typeInline: !typeStatement && /[{,]\s*type\s+[\w$]/.test(m[2]),
        };
    });
    const required = [...code.matchAll(REQUIRE)].map(m => ({
        from: m[2],
        values: m[1].startsWith('{') ? namesIn(m[1].replace(/:/g, ' as ')) : [{ name: 'default', local: m[1] }],
        typeStatement: false,
        typeInline: false,
    }));
    return [...imports, ...required];
}

/** The names of an import or export clause that are values: `a, { b as c, type D }`, `* as ns`. */
function namesIn(clause: string): ImportedName[] {
    const names: ImportedName[] = [];
    const star = /\*\s+as\s+([\w$]+)/.exec(clause);
    if (star) names.push({ name: '*', local: star[1] });
    const first = /^\s*([\w$]+)\s*(?:,|$)/.exec(clause);
    if (first) names.push({ name: 'default', local: first[1] });
    for (const part of (/\{([^}]*)\}/.exec(clause)?.[1] ?? '').split(',')) {
        const m = /^\s*(type\s+(?!as\b))?([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(part);
        if (m && !m[1]) names.push({ name: m[2], local: m[3] ?? m[2] });
    }
    return names;
}
