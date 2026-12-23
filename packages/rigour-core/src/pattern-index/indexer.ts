/**
 * Pattern Indexer: builds the index of what the codebase declares and keeps it up to date.
 *
 * Which files it holds is decided in indexed-files.ts, what each declares in declarations.ts.
 */

import * as fs from 'fs/promises';
import { statSync } from 'fs';
import * as path from 'path';
import type { IndexedFile, PatternEntry, PatternIndex, PatternIndexConfig, PatternIndexStats } from './types.js';
import { isGeneratedSource, isMinified } from '../review/generated-files.js';
import { CODE_EXTENSIONS, MIN_NAME_LENGTH, patternsOf, slashed } from './declarations.js';
import { EMBEDDING_TEXT_VERSION, embedPattern, packVector, unpackVector } from './embeddings.js';
import { filesToIndex, gitFiles, indexedBy, NOT_OURS } from './indexed-files.js';
import { hashContent } from './indexer-helpers.js';
import { searchable } from './reusable.js';
import { localStatePath } from '../utils/local-state.js';

const DEFAULT_CONFIG: PatternIndexConfig = {
    include: [],
    exclude: NOT_OURS,
    extensions: CODE_EXTENSIONS,
    indexTests: false,
    indexNodeModules: false,
    minNameLength: MIN_NAME_LENGTH,
    categories: {},
    useEmbeddings: false,
};

/** Raised when an index of an earlier version no longer says what this one does: such an index is built again (isCurrentIndex). */
const INDEX_VERSION = '2.0.0';
const BATCH_SIZE = 10;

/** Whether an index was written by this version's rules: one that was not lacks files, methods and body hashes. */
export function isCurrentIndex(index: Pick<PatternIndex, 'version'>): boolean {
    return index.version === INDEX_VERSION;
}

interface ReadFile { patterns: PatternEntry[]; info: IndexedFile }

export class PatternIndexer {
    private config: PatternIndexConfig;
    private rootDir: string;
    /** Whether the index holds a file git lists, by its path from the root: the same files a full build finds. */
    readonly covers: (relativePath: string) => boolean;

    constructor(rootDir: string, config: Partial<PatternIndexConfig> = {}) {
        this.rootDir = rootDir;
        this.config = { ...DEFAULT_CONFIG, ...config };
        this.covers = indexedBy(this.config);
    }

    async buildIndex(): Promise<PatternIndex> {
        return this.scan(new Map(), undefined);
    }

    /**
     * The index with every changed file read again. One written by an earlier version is read again whole, and keeps the
     * vectors of the entries that are still where they were.
     */
    async updateIndex(existingIndex: PatternIndex): Promise<PatternIndex> {
        if (isCurrentIndex(existingIndex)) return this.scan(readFiles(existingIndex), existingIndex);
        const vectors = new Map(existingIndex.patterns.filter(p => p.embedding?.length).map(p => [p.id, p.embedding]));
        return this.scan(new Map(), existingIndex, vectors);
    }

    private async scan(known: Map<string, ReadFile>, existing: PatternIndex | undefined, vectors = new Map<string, number[] | undefined>()): Promise<PatternIndex> {
        const startTime = Date.now();
        const files = await filesToIndex(this.rootDir, this.config);
        const patterns: PatternEntry[] = [];
        const read: IndexedFile[] = [];
        for (let i = 0; i < files.length; i += BATCH_SIZE) {
            for (const file of await Promise.all(files.slice(i, i + BATCH_SIZE).map(f => this.readFile(f, known.get(f))))) {
                if (!file) continue;
                for (const p of file.patterns) patterns.push(p);
                read.push(file.info);
            }
        }
        for (const p of patterns) if (vectors.has(p.id)) p.embedding = vectors.get(p.id);
        if (this.config.useEmbeddings) {
            const stale = !!existing && existing.embeddingTextVersion !== EMBEDDING_TEXT_VERSION;
            const pending = searchable(patterns).filter(p => stale || !p.embedding);
            if (!existing && pending.length) process.stderr.write(`Generating embeddings for ${pending.length} patterns...\n`);
            await embedAll(pending);
        }
        return this.assemble(existing, patterns, read, startTime);
    }

    /**
     * The index after an edit: the changed files read again. A file that depends on one is only marked as seen, since
     * what it declares has not changed, unless it was written since it was read.
     */
    async updateFiles(existingIndex: PatternIndex, changedFiles: string[], dependents: string[] = []): Promise<PatternIndex> {
        const startTime = Date.now();
        const infos = new Map(existingIndex.files.map(f => [slashed(f.path), f]));
        const seen = new Set(this.inside(dependents).filter(file => infos.has(file) && !writtenSince(path.join(this.rootDir, file), infos.get(file)!)));
        const changed = new Set(this.inside([...changedFiles, ...dependents]).filter(file => !seen.has(file) || changedFiles.includes(file)));
        const patterns = existingIndex.patterns.filter(pattern => !changed.has(slashed(pattern.file)));
        const now = new Date().toISOString();
        const files = existingIndex.files.filter(file => !changed.has(slashed(file.path))).map(file => (seen.has(slashed(file.path)) ? { ...file, indexedAt: now } : file));

        const unknown = [...changed].filter(file => !infos.has(file) && this.covers(file));
        const listed = unknown.length ? new Set(gitFiles(this.rootDir, unknown) ?? unknown) : new Set<string>();
        for (const file of changed) {
            if (!this.covers(file) || (!infos.has(file) && !listed.has(file))) continue; // git ignores it: a build's output
            const read = await this.readFile(file, undefined);
            if (!read) continue;
            if (this.config.useEmbeddings) await embedAll(searchable(read.patterns));
            for (const p of read.patterns) patterns.push(p);
            files.push(read.info);
        }
        return this.assemble(existingIndex, patterns, files, startTime);
    }

    /** The files under the root, by their path from it. */
    private inside(files: string[]): string[] {
        const root = path.resolve(this.rootDir);
        return files.flatMap(file => {
            const relative = path.relative(root, path.resolve(root, file));
            return !relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ? [] : [slashed(relative)];
        });
    }

    /** What a file declares; what was read before when its text is the same; nothing for one that is gone. A generated or minified file is listed with no entries: nobody edits or copies it. */
    private async readFile(file: string, known: ReadFile | undefined): Promise<ReadFile | undefined> {
        const absolute = path.join(this.rootDir, file);
        try {
            const content = await fs.readFile(absolute, 'utf-8');
            const hash = hashContent(content);
            if (known?.info.hash === hash) return { patterns: known.patterns, info: { ...known.info, path: file } };
            const patterns = isGeneratedSource(file, content) || isMinified(content) ? [] : patternsOf(absolute, content, this.rootDir, this.config.minNameLength);
            return { patterns, info: { path: file, hash, patternCount: patterns.length, indexedAt: new Date().toISOString() } };
        } catch (error: any) {
            if (error?.code !== 'ENOENT') console.error(`Error indexing ${file}:`, error);
            return undefined;
        }
    }

    private assemble(existing: PatternIndex | undefined, patterns: PatternEntry[], files: IndexedFile[], startTime: number): PatternIndex {
        // The version of the text its vectors were built from: kept in an update, so one never looks stale.
        const embedded = this.config.useEmbeddings ? EMBEDDING_TEXT_VERSION : existing?.embeddingTextVersion;
        return {
            version: INDEX_VERSION,
            ...(embedded === undefined ? {} : { embeddingTextVersion: embedded }),
            lastUpdated: new Date().toISOString(),
            rootDir: this.rootDir,
            patterns,
            stats: this.calculateStats(patterns, files, Date.now() - startTime),
            files,
        };
    }

    async enrichIndex(existingIndex: PatternIndex): Promise<PatternIndex> {
        const startTime = Date.now();
        const patterns = existingIndex.patterns.map(pattern => ({ ...pattern }));
        // An index embedded from an older text is re-embedded whole: mixed vectors would not compare.
        const stale = existingIndex.embeddingTextVersion !== EMBEDDING_TEXT_VERSION;
        const pending = searchable(patterns).filter(pattern => stale || !pattern.embedding?.length);
        if (pending.length > 0) {
            pending[0].embedding = await embedPattern(pending[0]);
            if (!pending[0].embedding.length) return existingIndex;
        }
        await embedAll(pending.slice(1));
        return {
            ...existingIndex,
            embeddingTextVersion: EMBEDDING_TEXT_VERSION,
            lastUpdated: new Date().toISOString(),
            patterns,
            stats: this.calculateStats(patterns, existingIndex.files, Date.now() - startTime),
        };
    }

    private calculateStats(
        patterns: PatternEntry[],
        files: IndexedFile[],
        durationMs: number,
    ): PatternIndexStats {
        const byType: Record<string, number> = {};
        for (const pattern of patterns) {
            byType[pattern.type] = (byType[pattern.type] || 0) + 1;
        }
        return {
            totalPatterns: patterns.length,
            totalFiles: files.length,
            byType: byType as PatternIndexStats['byType'],
            indexDurationMs: durationMs,
        };
    }
}

async function embedAll(patterns: PatternEntry[]): Promise<void> {
    for (let i = 0; i < patterns.length; i += BATCH_SIZE) {
        await Promise.all(patterns.slice(i, i + BATCH_SIZE).map(async pattern => {
            pattern.embedding = await embedPattern(pattern);
        }));
    }
}

/** An index's entries by the file they came from. */
function readFiles(index: PatternIndex): Map<string, ReadFile> {
    const files = new Map(index.files.map(info => [slashed(info.path), { patterns: [] as PatternEntry[], info }]));
    for (const p of index.patterns) files.get(slashed(p.file))?.patterns.push(p);
    return files;
}

/** Whether a file was written (or removed) after the index read it. */
function writtenSince(file: string, { indexedAt }: IndexedFile): boolean {
    try {
        return statSync(file).mtimeMs > (Date.parse(indexedAt) || 0);
    } catch {
        return true;
    }
}

// ---------------------------------------------------------------------------
// Standalone utilities (re-exported through pattern-index/index.ts)
// ---------------------------------------------------------------------------

export async function savePatternIndex(index: PatternIndex, outputPath: string): Promise<void> {
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    const patterns = index.patterns.map(p => (p.embedding?.length ? { ...p, embedding: packVector(p.embedding) } : p));
    await fs.writeFile(outputPath, JSON.stringify({ ...index, patterns }), 'utf-8');
}

export async function loadPatternIndex(indexPath: string): Promise<PatternIndex | null> {
    try {
        const content = await fs.readFile(indexPath, 'utf-8');
        const index = JSON.parse(content) as PatternIndex;
        for (const p of index.patterns ?? []) if (typeof p.embedding === 'string') p.embedding = unpackVector(p.embedding);
        return index;
    } catch {
        return null;
    }
}

export function getDefaultIndexPath(rootDir: string): string {
    return localStatePath(rootDir, 'patterns.json');
}
