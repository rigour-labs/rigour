/**
 * Pattern Indexer: builds the index of what the codebase declares and keeps it up to date.
 *
 * Which files it holds is decided in indexed-files.ts, what each declares in declarations.ts.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import type { IndexedFile, PatternEntry, PatternIndex, PatternIndexConfig } from './types.js';
import { isGeneratedSource, isMinified } from '../review/generated-files.js';
import { CODE_EXTENSIONS, MIN_NAME_LENGTH, patternsOf, slashed } from './declarations.js';
import { EMBEDDING_TEXT_VERSION, embedPattern } from './embeddings.js';
import { applyChanges, statsOf, type FileChange } from './index-changes.js';
import { INDEX_VERSION, isCurrentIndex } from './index-store.js';
import { filesOfOurs, filesToIndex, indexedBy, isSource, NOT_OURS } from './indexed-files.js';
import { hashContent } from './indexer-helpers.js';
import { searchable } from './reusable.js';
import { vectorKey } from './vectors.js';

export { getDefaultIndexPath, isCurrentIndex, loadPatternIndex, savePatternIndex } from './index-store.js';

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

const BATCH_SIZE = 10;

type ReadFile = NonNullable<FileChange['read']>;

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
     * vectors of the entries whose name and description are still what they were.
     */
    async updateIndex(existingIndex: PatternIndex): Promise<PatternIndex> {
        if (isCurrentIndex(existingIndex)) return this.scan(readFiles(existingIndex), existingIndex);
        const vectors = new Map(existingIndex.patterns.filter(p => p.embedding?.length).map(p => [vectorKey(p), p.embedding]));
        return this.scan(new Map(), existingIndex, vectors);
    }

    private async scan(known: Map<string, ReadFile>, existing: PatternIndex | undefined, vectors = new Map<string, number[] | undefined>()): Promise<PatternIndex> {
        const startTime = Date.now();
        const changesUntil = new Date(startTime).toISOString(); // what is read again from here on may not be in it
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
        if (vectors.size) for (const p of patterns) p.embedding = vectors.get(vectorKey(p));
        if (this.config.useEmbeddings) await embedLacking(patterns, existing);
        // The version of the text its vectors were built from: kept in an update, so one never looks stale.
        const embedded = this.config.useEmbeddings ? EMBEDDING_TEXT_VERSION : existing?.embeddingTextVersion;
        return {
            version: INDEX_VERSION,
            changesUntil,
            ...(embedded === undefined ? {} : { embeddingTextVersion: embedded }),
            lastUpdated: new Date().toISOString(),
            rootDir: this.rootDir,
            patterns,
            stats: statsOf(patterns, read, Date.now() - startTime),
            files: read,
        };
    }

    /** The index with the given files read again. */
    async updateFiles(existingIndex: PatternIndex, changedFiles: string[]): Promise<PatternIndex> {
        const held = new Set(existingIndex.files.map(f => f.path));
        return { ...applyChanges(existingIndex, await this.readChanges(changedFiles, file => held.has(file))), lastUpdated: new Date().toISOString() };
    }

    /**
     * The given files as they are now, for the index to take in. `holds`: whether it has a file already; one it does not
     * have is taken only when git would list it, so a build's output never is.
     */
    async readChanges(files: string[], holds: (file: string) => boolean): Promise<FileChange[]> {
        const given = [...new Set(this.inside(files))].map(file => ({ file, held: holds(file), source: this.covers(file) && isSource(path.join(this.rootDir, file)) }));
        const unknown = given.filter(f => f.source && !f.held).map(f => f.file);
        const ours = new Set(unknown.length ? filesOfOurs(this.rootDir, unknown) : []);
        const changes: FileChange[] = [];
        for (const { file, held, source } of given) {
            const read = source && (held || ours.has(file)) ? await this.readFile(file, undefined) : undefined;
            if (read) changes.push({ file, read });
            else if (held && !(source && isSource(path.join(this.rootDir, file)))) changes.push({ file }); // one that could not be read keeps what was known of it
        }
        return changes;
    }

    /** The files under the root, by their path from it. */
    private inside(files: string[]): string[] {
        const root = path.resolve(this.rootDir);
        return files.flatMap(file => {
            const relative = path.relative(root, path.resolve(root, file));
            return !relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ? [] : [slashed(relative)];
        });
    }

    /** What a file declares; what was read before when its text is the same; nothing for one that is gone. One that cannot be read keeps what was known. A generated or minified file is listed with no entries: nobody edits or copies it. */
    private async readFile(file: string, known: ReadFile | undefined): Promise<ReadFile | undefined> {
        const absolute = path.join(this.rootDir, file);
        try {
            const indexedAt = new Date().toISOString(); // before it is read: a write meanwhile is newer
            const content = await fs.readFile(absolute, 'utf-8');
            const hash = hashContent(content);
            if (known?.info.hash === hash) return { patterns: known.patterns, info: { ...known.info, path: file } };
            const patterns = isGeneratedSource(file, content) || isMinified(content) ? [] : patternsOf(absolute, content, this.rootDir, this.config.minNameLength);
            return { patterns, info: { path: file, hash, patternCount: patterns.length, indexedAt } };
        } catch (error: any) {
            if (error?.code === 'ENOENT') return undefined;
            console.error(`Error indexing ${file}:`, error);
            return known;
        }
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
            stats: statsOf(patterns, existingIndex.files, Date.now() - startTime),
        };
    }
}

/** Embeds what has no vector yet; everything, when those of `existing` were made from an older text. */
async function embedLacking(patterns: PatternEntry[], existing: PatternIndex | undefined): Promise<void> {
    const stale = !!existing && existing.embeddingTextVersion !== EMBEDDING_TEXT_VERSION;
    const pending = searchable(patterns).filter(p => stale || !p.embedding);
    if (!existing && pending.length) process.stderr.write(`Generating embeddings for ${pending.length} patterns...\n`);
    await embedAll(pending);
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
    const files = new Map(index.files.map(info => [info.path, { patterns: [] as PatternEntry[], info }]));
    for (const p of index.patterns) files.get(p.file)?.patterns.push(p);
    return files;
}
