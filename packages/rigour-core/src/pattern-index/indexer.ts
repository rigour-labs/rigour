/**
 * Pattern Indexer
 *
 * Scans the codebase and extracts patterns using AST parsing.
 * This is the core engine of the Pattern Index system.
 *
 * Language-specific extractors live in indexer-lang.ts.
 * TypeScript/JS AST helpers live in indexer-ts.ts.
 * Pure utility functions live in indexer-helpers.ts.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { walkFiles } from '../utils/scanner.js';
import ts from 'typescript';
import micromatch from 'micromatch';
import type {
    PatternEntry,
    PatternIndex,
    PatternIndexConfig,
    PatternIndexStats,
    IndexedFile,
} from './types.js';
import { EMBEDDING_TEXT_VERSION, embedPattern } from './embeddings.js';
import { hashContent } from './indexer-helpers.js';
import {
    extractGoPatterns,
    extractRustPatterns,
    extractJVMStylePatterns,
    extractPythonPatterns,
    extractGenericCPatterns,
} from './indexer-lang.js';
import { nodeToPattern } from './indexer-ts.js';
import { directoriesAsGlobs, withDirectoryForms } from '../utils/glob-paths.js';
import { localStatePath } from '../utils/local-state.js';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const DEFAULT_CONFIG: PatternIndexConfig = {
    include: ['**/src/**/*', 'lib/**/*', 'app/**/*', 'components/**/*', 'utils/**/*', 'hooks/**/*', '**/tests/**/*', '**/test/**/*'],
    exclude: [
        '**/node_modules/**', '**/dist/**', '**/build/**', '**/.git/**',
        '**/coverage/**', '**/venv/**', '**/.venv/**', '**/__pycache__/**',
        '**/site-packages/**', '**/.pytest_cache/**', '**/target/**',
        '**/bin/**', '**/.gradle/**', '**/.mvn/**',
    ],
    extensions: ['.ts', '.tsx', '.js', '.jsx', '.py', '.go', '.rs', '.java', '.cpp', '.h', '.rb', '.php', '.cs', '.kt'],
    indexTests: false,
    indexNodeModules: false,
    minNameLength: 2,
    categories: {},
    useEmbeddings: false,
};

const INDEX_VERSION = '1.0.0';

// ---------------------------------------------------------------------------
// PatternIndexer class
// ---------------------------------------------------------------------------

export class PatternIndexer {
    private config: PatternIndexConfig;
    private rootDir: string;

    constructor(rootDir: string, config: Partial<PatternIndexConfig> = {}) {
        this.rootDir = rootDir;
        this.config = { ...DEFAULT_CONFIG, ...config };
    }

    async buildIndex(): Promise<PatternIndex> {
        const startTime = Date.now();
        const files = await this.findFiles();

        const BATCH_SIZE = 10;
        const patterns: PatternEntry[] = [];
        const indexedFiles: IndexedFile[] = [];

        for (let i = 0; i < files.length; i += BATCH_SIZE) {
            const batch = files.slice(i, i + BATCH_SIZE);
            const results = await Promise.all(batch.map(async (file) => {
                try {
                    const relativePath = slashed(path.relative(this.rootDir, file));
                    const content = await fs.readFile(file, 'utf-8');
                    const fileHash = hashContent(content);
                    const filePatterns = await this.extractPatterns(file, content);
                    return {
                        patterns: filePatterns,
                        fileInfo: {
                            path: relativePath,
                            hash: fileHash,
                            patternCount: filePatterns.length,
                            indexedAt: new Date().toISOString(),
                        },
                    };
                } catch (error) {
                    console.error(`Error indexing ${file}:`, error);
                    return null;
                }
            }));

            for (const result of results) {
                if (result) {
                    patterns.push(...result.patterns);
                    indexedFiles.push(result.fileInfo);
                }
            }
        }

        if (this.config.useEmbeddings && patterns.length > 0) {
            process.stderr.write(`Generating embeddings for ${patterns.length} patterns...\n`);
            for (let i = 0; i < patterns.length; i += BATCH_SIZE) {
                const batch = patterns.slice(i, i + BATCH_SIZE);
                await Promise.all(batch.map(async (pattern) => {
                    pattern.embedding = await embedPattern(pattern);
                }));
            }
        }

        const endTime = Date.now();
        const stats = this.calculateStats(patterns, indexedFiles, endTime - startTime);

        return {
            version: INDEX_VERSION,
            // Set only when this build embedded the patterns.
            ...(this.config.useEmbeddings ? { embeddingTextVersion: EMBEDDING_TEXT_VERSION } : {}),
            lastUpdated: new Date().toISOString(),
            rootDir: this.rootDir,
            patterns,
            stats,
            files: indexedFiles,
        };
    }

    async updateIndex(existingIndex: PatternIndex): Promise<PatternIndex> {
        const startTime = Date.now();
        const files = await this.findFiles();

        const updatedPatterns: PatternEntry[] = [];
        const updatedFiles: IndexedFile[] = [];

        const existingFileMap = new Map(existingIndex.files.map(f => [slashed(f.path), f]));

        const BATCH_SIZE = 10;
        for (let i = 0; i < files.length; i += BATCH_SIZE) {
            const batch = files.slice(i, i + BATCH_SIZE);
            const results = await Promise.all(batch.map(async (file) => {
                const relativePath = slashed(path.relative(this.rootDir, file));
                const content = await fs.readFile(file, 'utf-8');
                const fileHash = hashContent(content);
                const existingFile = existingFileMap.get(relativePath);

                if (existingFile && existingFile.hash === fileHash) {
                    const existingPatterns = existingIndex.patterns.filter(p => slashed(p.file) === relativePath);
                    return { patterns: existingPatterns, fileInfo: existingFile };
                }

                const filePatterns = await this.extractPatterns(file, content);
                return {
                    patterns: filePatterns,
                    fileInfo: {
                        path: relativePath,
                        hash: fileHash,
                        patternCount: filePatterns.length,
                        indexedAt: new Date().toISOString(),
                    },
                };
            }));

            for (const result of results) {
                updatedPatterns.push(...result.patterns);
                updatedFiles.push(result.fileInfo);
            }
        }

        if (this.config.useEmbeddings && updatedPatterns.length > 0) {
            for (let i = 0; i < updatedPatterns.length; i += BATCH_SIZE) {
                const batch = updatedPatterns.slice(i, i + BATCH_SIZE);
                await Promise.all(batch.map(async (pattern) => {
                    if (!pattern.embedding) {
                        pattern.embedding = await embedPattern(pattern);
                    }
                }));
            }
        }

        const endTime = Date.now();
        const stats = this.calculateStats(updatedPatterns, updatedFiles, endTime - startTime);

        return {
            version: INDEX_VERSION,
            // Kept from the index being updated, so an incremental update never looks stale.
            embeddingTextVersion: this.config.useEmbeddings ? EMBEDDING_TEXT_VERSION : existingIndex.embeddingTextVersion,
            lastUpdated: new Date().toISOString(),
            rootDir: this.rootDir,
            patterns: updatedPatterns,
            stats,
            files: updatedFiles,
        };
    }

    async updateFiles(existingIndex: PatternIndex, changedFiles: string[]): Promise<PatternIndex> {
        const startTime = Date.now();
        const root = path.resolve(this.rootDir);
        const changed = new Set(changedFiles.flatMap(file => {
            const absolute = path.resolve(root, file);
            const relative = path.relative(root, absolute);
            if (!relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return [];
            return [slashed(relative)];
        }));
        const patterns = existingIndex.patterns.filter(pattern => !changed.has(slashed(pattern.file)));
        const files = existingIndex.files.filter(file => !changed.has(slashed(file.path)));

        for (const relativePath of changed) {
            const absolutePath = path.join(root, relativePath);
            if (!this.covers(relativePath)) continue;
            try {
                const content = await fs.readFile(absolutePath, 'utf-8');
                const filePatterns = await this.extractPatterns(absolutePath, content);
                if (this.config.useEmbeddings) {
                    await Promise.all(filePatterns.map(async pattern => {
                        pattern.embedding = await embedPattern(pattern);
                    }));
                }
                patterns.push(...filePatterns);
                files.push({
                    path: relativePath,
                    hash: hashContent(content),
                    patternCount: filePatterns.length,
                    indexedAt: new Date().toISOString(),
                });
            } catch (error: any) {
                if (error?.code !== 'ENOENT') throw error;
            }
        }

        return {
            version: INDEX_VERSION,
            embeddingTextVersion: this.config.useEmbeddings ? EMBEDDING_TEXT_VERSION : existingIndex.embeddingTextVersion,
            lastUpdated: new Date().toISOString(),
            rootDir: this.rootDir,
            patterns,
            files,
            stats: this.calculateStats(patterns, files, Date.now() - startTime),
        };
    }

    async enrichIndex(existingIndex: PatternIndex): Promise<PatternIndex> {
        const startTime = Date.now();
        const patterns = existingIndex.patterns.map(pattern => ({ ...pattern }));
        // An index embedded from an older text is re-embedded whole: mixed vectors would not compare.
        const stale = existingIndex.embeddingTextVersion !== EMBEDDING_TEXT_VERSION;
        const pending = patterns.filter(pattern => stale || !pattern.embedding?.length);
        if (pending.length > 0) {
            pending[0].embedding = await embedPattern(pending[0]);
            if (!pending[0].embedding.length) return existingIndex;
        }
        const batchSize = 10;
        for (let i = 1; i < pending.length; i += batchSize) {
            await Promise.all(pending.slice(i, i + batchSize).map(async pattern => {
                pattern.embedding = await embedPattern(pattern);
            }));
        }
        return {
            ...existingIndex,
            embeddingTextVersion: EMBEDDING_TEXT_VERSION,
            lastUpdated: new Date().toISOString(),
            patterns,
            stats: this.calculateStats(patterns, existingIndex.files, Date.now() - startTime),
        };
    }

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    /** Whether the index holds this file, by its path from the root: the same files a full build finds. */
    covers(relativePath: string): boolean {
        const file = relativePath.replace(/\\/g, '/');
        return this.config.extensions.includes(path.extname(file).toLowerCase())
            && micromatch.isMatch(file, this.config.include, { dot: false })
            && !micromatch.isMatch(file, this.excluded(), { dot: true });
    }

    private excluded(): string[] {
        return this.config.indexTests ? this.config.exclude : [...this.config.exclude, '**/*.test.*', '**/*.spec.*', '**/__tests__/**'];
    }

    private async findFiles(): Promise<string[]> {
        const patterns = this.config.include
            .map(p => this.config.extensions.map(ext => (p.endsWith('*') ? `${p}${ext}` : p)))
            .flat();

        // Never into a linked folder (utils/scanner.ts walkFiles).
        return walkFiles(directoriesAsGlobs(this.rootDir, patterns), {
            cwd: this.rootDir,
            absolute: true,
            ignore: withDirectoryForms(this.excluded()),
            expandDirectories: false,
            gitignore: true,
        });
    }

    private async extractPatterns(filePath: string, content: string): Promise<PatternEntry[]> {
        return patternsOf(filePath, content, this.rootDir, this.config.minNameLength);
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

/**
 * What `content` declares (functions, classes, types, constants), read as the file `filePath` by its extension. Pure:
 * the content need not be on disk, so a briefing can read what an agent is about to write.
 */
export function patternsOf(filePath: string, content: string, rootDir: string, minNameLength = DEFAULT_CONFIG.minNameLength): PatternEntry[] {
    return declarations(filePath, content, rootDir, minNameLength).map(p => ({ ...p, file: slashed(p.file) }));
}

/** A path as the index keeps it, on every system: an entry must be found again by the file it came from. */
function slashed(file: string): string {
    return file.split(path.sep).join('/');
}

function declarations(filePath: string, content: string, rootDir: string, minNameLength: number): PatternEntry[] {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.py') return extractPythonPatterns(filePath, content, rootDir, minNameLength);
    if (ext === '.go') return extractGoPatterns(filePath, content, rootDir);
    if (ext === '.rs') return extractRustPatterns(filePath, content, rootDir);
    if (ext === '.java' || ext === '.kt' || ext === '.cs') return extractJVMStylePatterns(filePath, content, rootDir);
    if (['.ts', '.tsx', '.js', '.jsx'].includes(ext)) {
        const patterns: PatternEntry[] = [];
        const relativePath = path.relative(rootDir, filePath);
        const sourceFile = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, scriptKind(ext));
        const visit = (node: ts.Node) => {
            const pattern = nodeToPattern(node, sourceFile, relativePath, content, minNameLength);
            if (pattern) patterns.push(pattern);
            ts.forEachChild(node, visit);
        };
        visit(sourceFile);
        return patterns;
    }
    return extractGenericCPatterns(filePath, content);
}

function scriptKind(ext: string): ts.ScriptKind {
    return { '.tsx': ts.ScriptKind.TSX, '.js': ts.ScriptKind.JS, '.jsx': ts.ScriptKind.JSX }[ext] ?? ts.ScriptKind.TS;
}

// ---------------------------------------------------------------------------
// Standalone utilities (re-exported through pattern-index/index.ts)
// ---------------------------------------------------------------------------

export async function savePatternIndex(index: PatternIndex, outputPath: string): Promise<void> {
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    // One line: indented, each number of each vector takes a line of its own, and the file is over twice the size to read.
    await fs.writeFile(outputPath, JSON.stringify(index), 'utf-8');
}

export async function loadPatternIndex(indexPath: string): Promise<PatternIndex | null> {
    try {
        const content = await fs.readFile(indexPath, 'utf-8');
        return JSON.parse(content) as PatternIndex;
    } catch {
        return null;
    }
}

export function getDefaultIndexPath(rootDir: string): string {
    return localStatePath(rootDir, 'patterns.json');
}
