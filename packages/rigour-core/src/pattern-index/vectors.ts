/**
 * The index's vectors, in a file of their own (`patterns.vectors.json`): they are most of what an index weighs, and only
 * a search by meaning reads them. Each is kept by the text it was made from, so an entry that moved, or whose body
 * changed, still has its own, and one whose name or description changed has none until it is embedded again.
 */
import { besideIndex, startOf, textOf } from './index-changes.js';
import { EMBEDDING_TEXT_VERSION, packVector, patternEmbeddingText, unpackVector } from './embeddings.js';
import { hashContent } from './indexer-helpers.js';
import type { PatternEntry, PatternIndex } from './types.js';
import { writeWhole } from '../utils/write-whole.js';

interface VectorFile { textVersion: number; vectors: Record<string, string> }

export const vectorsPath = (indexPath: string) => besideIndex(indexPath, 'vectors.json');

/** What an entry's vector is kept by: vectors of two versions of the text never meet (EMBEDDING_TEXT_VERSION). */
export const vectorKey = (entry: PatternEntry) => hashContent(patternEmbeddingText(entry));

function keptVectors(indexPath: string): VectorFile['vectors'] {
    try {
        const kept = JSON.parse(textOf(vectorsPath(indexPath))) as VectorFile;
        return kept.textVersion === EMBEDDING_TEXT_VERSION ? kept.vectors : {};
    } catch {
        return {};
    }
}

/** Whether vectors a search can use are kept, without reading them. */
export function meaningIsKept(indexPath: string): boolean {
    return startOf(vectorsPath(indexPath))?.startsWith(`{"textVersion":${EMBEDDING_TEXT_VERSION},`) ?? false;
}

/** The index with the vectors kept for its entries: numbers, or still packed for a reader that compares only some. */
export function withVectors(index: PatternIndex, indexPath: string, packed = false): PatternIndex {
    const vectors = keptVectors(indexPath);
    let found = false;
    const patterns = index.patterns.map(p => {
        const vector = p.embedding ?? vectors[vectorKey(p)];
        if (!vector) return p;
        found ||= !p.embedding;
        // A reader that asks for them packed knows it (likely-code.ts); an earlier format's index has them inline.
        return { ...p, embedding: (typeof vector === 'string' && !packed ? unpackVector(vector) : vector) as number[] };
    });
    return { ...index, ...(found ? { embeddingTextVersion: EMBEDDING_TEXT_VERSION } : {}), patterns };
}

/** Keeps the vectors an index carries, beside those kept before for its other entries. Nothing for an index without any. */
export function saveVectors(index: PatternIndex, indexPath: string): void {
    if (index.embeddingTextVersion !== EMBEDDING_TEXT_VERSION || !index.patterns.some(p => p.embedding?.length)) return;
    const before = keptVectors(indexPath);
    const vectors: VectorFile['vectors'] = {};
    for (const p of index.patterns) {
        const key = vectorKey(p);
        const vector = p.embedding?.length ? packed(p.embedding) : before[key];
        if (vector) vectors[key] = vector;
    }
    writeWhole(vectorsPath(indexPath), JSON.stringify({ textVersion: EMBEDDING_TEXT_VERSION, vectors } satisfies VectorFile));
}

const packed = (vector: number[] | string) => (typeof vector === 'string' ? vector : packVector(vector));
