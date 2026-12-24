/**
 * Before writing a function: does the codebase already have it, and is what
 * would be reused itself out of date? Shared by the MCP rigour_check_pattern
 * tool and the CLI `rigour check-pattern`.
 *
 * BLOCK means an exact or near-certain match (reuse it): the same name, or the
 * same code under any name, with the same constants and types. WARN means a similar function exists (look before
 * writing). With neither, the code that may do it already by its words is
 * listed for the agent to judge. Deprecations come from the matched function's
 * own source, never from its name.
 */
import fs from 'fs-extra';
import path from 'path';
import { likelyCode } from '../brief/likely-code.js';
import { declaredIn, differsSaid, originalOf, readText } from './copies.js';
import { PatternMatcher } from './matcher.js';
import { StalenessDetector } from './staleness.js';
import type { PatternEntry, PatternIndex, PatternMatch, StalenessIssue } from './types.js';

export interface PatternQuery {
    name: string;
    type?: string;
    intent?: string;
    signature?: string;
    keywords?: string[];
    /** The file it will be written to. */
    file?: string;
    /** Its code, when there is some already: found under any name. */
    code?: string;
}

export interface PatternAssessment {
    action: 'BLOCK' | 'WARN' | 'ALLOW';
    match?: PatternMatch;
    suggestion: string;
    /** Deprecated usage inside the matched function, if any. */
    deprecations: StalenessIssue[];
    /** With no match: existing code that may do it, by its words (brief/likely-code.ts), likeliest first. */
    candidates?: PatternEntry[];
}

export async function assessPattern(cwd: string, index: PatternIndex, query: PatternQuery): Promise<PatternAssessment> {
    const copy = copyOf(cwd, index, query);
    if (copy) return copy;
    const result = await new PatternMatcher(index).match(query);
    if (result.status !== 'FOUND_SIMILAR') {
        const candidates = result.status === 'NO_MATCH' ? likelyCode(cwd, index.patterns, { goal: `${query.name} ${query.intent ?? ''} ${query.keywords?.join(' ') ?? ''}`, ...(query.file ? { files: [query.file] } : {}) }) : [];
        return { action: 'ALLOW', suggestion: '', deprecations: [], ...(candidates.length ? { candidates } : {}) };
    }
    const match = result.matches[0];
    const source = await readPatternSource(cwd, match.pattern);
    const staleness = source ? await new StalenessDetector(cwd).checkStaleness(source, match.pattern.file) : undefined;
    return {
        action: result.action,
        match,
        suggestion: result.suggestion,
        deprecations: staleness && staleness.status !== 'FRESH' ? staleness.issues : [],
    };
}

/** Code the codebase has word for word, or with its variables renamed: read from what is given, or from the file when it is written there already. */
function copyOf(cwd: string, index: PatternIndex, { name, code, file = 'new.ts' }: PatternQuery): PatternAssessment | undefined {
    const written = code ?? readText(path.join(cwd, file));
    if (!written) return undefined;
    const declared = declaredIn(path.join(cwd, file), written, cwd).filter(p => p.shapeHash && (code || p.name === name));
    const plan = declared.find(p => p.name === name) ?? declared[0];
    const original = plan && originalOf(cwd, plan, { text: written, ...(code ? { rest: readText(path.join(cwd, file)) ?? '' } : {}) }, index.patterns, p => p.file !== file || p.name !== plan.name);
    if (!original) return undefined;
    const { entry, renamed, differs } = original;
    if (differs.length) {
        const nearly = `nearly the same code: ${differsSaid(differs)}`;
        return {
            action: 'WARN',
            match: { pattern: entry, matchType: 'code', confidence: 80, reason: `"${entry.name}" in ${entry.file} is ${nearly}` },
            suggestion: `"${entry.name}" in "${entry.file}" is ${nearly}. Look at it first: one function that takes what differs may do for both.`,
            deprecations: [],
        };
    }
    return {
        action: 'BLOCK',
        match: { pattern: entry, matchType: 'code', confidence: 100, reason: `The same code${renamed ? ' with other variable names' : ''}: "${entry.name}" in ${entry.file}` },
        suggestion: `"${entry.name}" in "${entry.file}" is the same code${renamed ? ' with other variable names' : ''}. ${entry.exported ? 'Use it' : 'Export it, or move it where both can use it,'} instead of writing a second copy.`,
        deprecations: [],
    };
}

/** The lines a pattern spans, or undefined when its file cannot be read. */
async function readPatternSource(cwd: string, pattern: Pick<PatternEntry, 'file' | 'line' | 'endLine'>): Promise<string | undefined> {
    try {
        const lines = (await fs.readFile(path.join(cwd, pattern.file), 'utf8')).split('\n');
        return lines.slice(Math.max(0, pattern.line - 1), pattern.endLine).join('\n');
    } catch {
        return undefined;
    }
}
