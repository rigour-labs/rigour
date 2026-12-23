/**
 * Pattern Indexer — Pure Utility Helpers
 *
 * Standalone pure functions shared by the language extractors and the indexer.
 */

import { createHash } from 'crypto';
import type { PatternEntry, PatternType } from './types.js';

// ---------------------------------------------------------------------------
// Hashing / ID generation
// ---------------------------------------------------------------------------

/** SHA-256 of `content`, truncated to 16 hex chars. */
export function hashContent(content: string): string {
    return createHash('sha256').update(content).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------
// Pattern entry construction
// ---------------------------------------------------------------------------

export interface PatternEntryParams {
    type: PatternType;
    name: string;
    file: string;
    line: number;
    endLine: number;
    signature: string;
    description: string;
    keywords: string[];
    content: string;
    exported: boolean;
    container?: string;
    bodyHash?: string;
    shapeHash?: string;
}

/** A signature or a description longer than this says no more to a reader, and the index is read on every edit. */
const TEXT_CAP = 400;

/** Build a complete PatternEntry from constituent parts. */
export function createPatternEntry(params: PatternEntryParams): PatternEntry {
    const { content, ...kept } = params;
    const id = hashContent(`${params.file}:${params.name}:${params.line}`);
    const hash = hashContent(content);

    return {
        id,
        ...kept,
        signature: params.signature.slice(0, TEXT_CAP),
        description: params.description.replace(/\s+/g, ' ').trim().slice(0, TEXT_CAP),
        hash,
        usageCount: 0,
        indexedAt: new Date().toISOString(),
    };
}

// ---------------------------------------------------------------------------
// Keyword extraction
// ---------------------------------------------------------------------------

/** Split camelCase / PascalCase / snake_case names into unique lowercase words. */
export function extractKeywords(name: string): string[] {
    const words = name
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .toLowerCase()
        .split(/[\s_-]+/)
        .filter(w => w.length > 1);

    return [...new Set(words)];
}
