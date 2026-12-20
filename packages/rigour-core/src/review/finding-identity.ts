/**
 * What a finding is, apart from where it is: the material its dismissal key is built from (quiet.ts findingKey).
 *
 * A key must outlast edits that do not touch the finding. A check's message often names a line (`L12:`,
 * `src/a.ts:12`, `at line 12`) or a number that moves with the code (a count, a percentage, a size), so those are taken
 * out of the key. What then tells two findings apart is their subject: a check that knows it says so in `keyDetails`
 * (the import specifier, the function, the rule and the call); for any other, a finding whose message named its line
 * is keyed on the text of that line instead, which stays the same however far an edit above moves it.
 */
import fs from 'fs';
import path from 'path';
import type { Failure } from '../types/index.js';

/** `L12:` and `L12-14` (a grouped finding's lines), `(L12)` in text. */
const L_REF = /\bL\d+(?:[-–]L?\d+)?\b/g;
/**
 * `src/a.ts:12`, `a.py:12:4`, `a.ts:12-14`: the file stays, the position goes. A URL's host and port
 * (`https://example.com:8080`) are not a file and are left alone.
 */
const FILE_LINE = /(?<!\/\/[^\s/]*)(\.[A-Za-z][A-Za-z0-9]{0,7}):\d+(?::\d+)?(?:[-–]\d+)?\b/g;
/** `line 12`, `at line 12`, `lines 3-9`, `line: 12`. */
const WORD_LINE = /\b(lines?)(?:\s+|:\s*)\d+(?:\s*(?:[-–,]|to|and)\s*\d+)*\b/gi;

/** A share that moves with every edit: `73%`, `12.5 %`. */
const PERCENT = /[-+]?\b\d+(?:\.\d+)?\s?%/g;
/** A count before and after: `went from 500 to 502`, `(was 3, now 5)`. */
const FROM_TO = /\bfrom \d+(?:\.\d+)? to \d+(?:\.\d+)?\b/gi;
const WAS_NOW = /\bwas \d+(?:\.\d+)?, now \d+(?:\.\d+)?\b/gi;
/** A count or size with its unit, a word between allowed: `502 lines`, `4 near-identical copies`, `3 files`, `12 ms`. A number that names something stays. */
const COUNTED = new RegExp(String.raw`\b\d+(?:\.\d+)?\s?(?=(?:[A-Za-z-]+\s)?(?:lines?|LOC|chars?|characters|bytes?|[KMG]i?B|ms|seconds?|minutes?|mins?|hours?|days?|times|places|files?|copies|strategies|occurrences|statements?|branch(?:es)?|parameters?|params|methods?|functions?|calls?|usages?|references?|tokens?|items?|entries|agents?)\b)`, 'gi');

/** `message` without the line references in it: the same text wherever the finding moves to. */
export function withoutLines(message: string): string {
    return message.replace(L_REF, 'L').replace(FILE_LINE, '$1').replace(WORD_LINE, '$1');
}

/** `message` without line references, and with counts, percentages and sizes as `N`: what a key is built from. */
export function stableKeyMaterial(message: string): string {
    return withoutLines(message)
        .replace(PERCENT, 'N%')
        .replace(FROM_TO, 'from N to N')
        .replace(WAS_NOW, 'was N, now N')
        .replace(COUNTED, 'N ');
}

/** The first line a message names, when the finding itself carries none: `L12:`, `a.ts:12`, `line 12`. */
function lineNamedIn(message: string): number | undefined {
    const named = /\bL(\d+)\b|\.[A-Za-z][A-Za-z0-9]{0,7}:(\d+)\b|\blines?(?:\s+|:\s*)(\d+)\b/i.exec(message);
    const line = named ? Number(named[1] ?? named[2] ?? named[3]) : NaN;
    return Number.isInteger(line) && line > 0 ? line : undefined;
}

/** Reads a file's lines once per pass; undefined when it cannot be read. */
export type LineReader = (file: string, line: number) => string | undefined;

export function lineReader(cwd: string): LineReader {
    const files = new Map<string, string[] | null>();
    return (file, line) => {
        if (!files.has(file)) {
            try {
                files.set(file, fs.readFileSync(path.resolve(cwd, file), 'utf8').split('\n'));
            } catch {
                files.set(file, null);
            }
        }
        const text = files.get(file)?.[line - 1]?.trim().replace(/\s+/g, ' ');
        return text ? text.slice(0, 200) : undefined;
    };
}

/**
 * The finding with what identifies it apart from its line. A finding whose check named its subject (`keyDetails`) is
 * returned as it is. One whose message named a line is keyed on that message without it plus the code on its line, so
 * two `var`s in one file stay two findings and neither changes key when lines are added above. Any other is returned
 * as it is: its key is its message, with counts and percentages taken out (findingKey).
 */
export function identifyFinding(failure: Failure, read: LineReader): Failure {
    if (failure.keyDetails !== undefined) return failure;
    const lineFree = withoutLines(failure.details);
    if (lineFree === failure.details) return failure;
    const file = failure.files?.[0];
    const line = failure.line ?? lineNamedIn(failure.details);
    const code = file && line ? read(file, line) : undefined;
    return { ...failure, keyDetails: code ? `${lineFree}\u0000${code}` : lineFree };
}

export function identifyFindings(cwd: string, failures: Failure[]): Failure[] {
    const read = lineReader(cwd);
    return failures.map(failure => identifyFinding(failure, read));
}
