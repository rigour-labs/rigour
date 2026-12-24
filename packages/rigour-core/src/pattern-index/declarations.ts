/**
 * What a source file declares, read by its extension into index entries. Pure: the text need not be on disk, so a
 * briefing can read what an agent is about to write, and a review what a function's body is.
 */
import path from 'path';
import ts from 'typescript';
import type { Lang } from './code-lexer.js';
import { extractBracePatterns } from './indexer-braces.js';
import { extractPythonPatterns, extractRubyPatterns } from './indexer-indented.js';
import { extractGoPatterns, extractRustPatterns } from './indexer-lang.js';
import { extractTsPatterns } from './indexer-ts.js';
import { SourceText } from './source-text.js';
import type { PatternEntry } from './types.js';

const LANG: Record<string, Lang> = {
    '.ts': 'js', '.tsx': 'js', '.js': 'js', '.jsx': 'js', '.mjs': 'js', '.cjs': 'js', '.mts': 'js', '.cts': 'js', '.vue': 'js', '.svelte': 'js',
    '.py': 'python', '.go': 'go', '.rs': 'rust', '.java': 'java', '.kt': 'kotlin', '.cs': 'csharp', '.rb': 'ruby', '.php': 'php',
};
/** The languages the index reads, by file extension. */
export const CODE_EXTENSIONS = Object.keys(LANG);

/** Names shorter than this say nothing to look for. */
export const MIN_NAME_LENGTH = 2;

/** The functions, classes, types and constants `content` declares, read as the file `filePath`. */
export function patternsOf(filePath: string, content: string, rootDir: string, minNameLength = MIN_NAME_LENGTH): PatternEntry[] {
    return readDeclared(filePath, content, rootDir, minNameLength).entries;
}

/** The same, with the text they were read from. */
export function readDeclared(filePath: string, content: string, rootDir: string, minNameLength = MIN_NAME_LENGTH): { entries: PatternEntry[]; source?: SourceText } {
    const ext = path.extname(filePath).toLowerCase();
    const lang = LANG[ext];
    if (!lang) return { entries: [] };
    const scripts = ext === '.vue' || ext === '.svelte' ? scriptsOnly(content) : content;
    const source = new SourceText(slashed(path.relative(rootDir, filePath)), scripts, lang);
    return { entries: lang === 'js' ? extractTsPatterns(source, scriptKind(ext, content), minNameLength) : extracted(source, minNameLength), source };
}

function extracted(source: SourceText, minNameLength: number): PatternEntry[] {
    const { lang } = source;
    if (lang === 'python') return extractPythonPatterns(source, minNameLength);
    if (lang === 'ruby') return extractRubyPatterns(source, minNameLength);
    if (lang === 'go') return extractGoPatterns(source);
    if (lang === 'rust') return extractRustPatterns(source);
    return extractBracePatterns(source);
}

/** A path as the index keeps it, on every system: an entry must be found again by the file it came from. */
export function slashed(file: string): string {
    return file.split(path.sep).join('/');
}

/** A component's `<script>` blocks where they stand, with everything around them blanked, so lines stay the file's own. */
function scriptsOnly(content: string): string {
    const blank = (text: string) => text.replace(/[^\n]/g, ' ');
    let out = '';
    let at = 0;
    for (const m of content.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script>/gi)) {
        const from = m.index + m[1].length;
        out += blank(content.slice(at, from)) + m[2];
        at = from + m[2].length;
    }
    return out + blank(content.slice(at));
}

function scriptKind(ext: string, content: string): ts.ScriptKind {
    if (ext === '.tsx' || /^\.(vue|svelte)$/.test(ext) && /<script\b[^>]*\blang=["'][jt]sx["']/i.test(content)) return ts.ScriptKind.TSX;
    if (ext === '.jsx') return ts.ScriptKind.JSX;
    return /^\.[mc]?js$/.test(ext) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
}
