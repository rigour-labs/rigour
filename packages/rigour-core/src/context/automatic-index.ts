import { spawnSync } from 'child_process';
import fs from 'fs-extra';
import path from 'path';
import { PatternIndexer, getDefaultIndexPath, loadPatternIndex, savePatternIndex } from '../pattern-index/indexer.js';
import type { PatternIndex } from '../pattern-index/types.js';
import { EMBEDDING_TEXT_VERSION } from '../pattern-index/embeddings.js';
import { affectedDependents, buildDependencyGraph, updateDependencyGraph, type DependencyGraph } from './dependency-graph.js';
import { seedIndex } from './seed-index.js';
import { assertOwnRepository } from '../utils/profile.js';
import { localStatePath } from '../utils/local-state.js';

export type SemanticIndexStatus = 'disabled' | 'warming' | 'ready' | 'degraded';

export interface AutomaticIndexStatus {
    structural: 'missing' | 'ready' | 'degraded';
    graph: 'missing' | 'ready' | 'degraded';
    semantic: SemanticIndexStatus;
    message?: string;
    updatedAt: string;
}

const enrichmentJobs = new Map<string, Promise<void>>();

function projectRelativeFiles(cwd: string, files: string[]): string[] {
    const root = path.resolve(cwd);
    return files.flatMap(file => {
        const relative = path.relative(root, path.resolve(root, file));
        if (!relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return [];
        return [relative.split(path.sep).join('/')];
    });
}

export function mergeSemanticEmbeddings(latest: PatternIndex, enriched: PatternIndex): PatternIndex {
    const embeddings = new Map(
        enriched.patterns
            .filter(pattern => pattern.embedding?.length)
            .map(pattern => [pattern.id, pattern.embedding] as const),
    );
    return {
        ...latest,
        lastUpdated: new Date().toISOString(),
        patterns: latest.patterns.map(pattern => ({
            ...pattern,
            embedding: embeddings.get(pattern.id) ?? pattern.embedding,
        })),
    };
}

function statusPath(cwd: string): string {
    return localStatePath(cwd, 'index-status.json');
}

async function writeStatus(cwd: string, status: AutomaticIndexStatus): Promise<void> {
    if (!assertOwnRepository(cwd)) return;
    await fs.ensureDir(path.dirname(statusPath(cwd)));
    await fs.writeJson(statusPath(cwd), status, { spaces: 2 });
}

/** Embedded, and from the current embedding text (an older one is re-embedded on enrichment). */
function hasCurrentEmbeddings(index: PatternIndex): boolean {
    return index.embeddingTextVersion === EMBEDDING_TEXT_VERSION
        && index.patterns.some(pattern => (pattern.embedding?.length ?? 0) > 0);
}

/**
 * What an explicit `rigour index` (CLI or MCP) chose, so automatic indexing and Studio's health
 * agree with it: 'disabled' for --no-semantic, else ready or degraded by what was embedded.
 */
export async function recordIndexChoice(cwd: string, index: PatternIndex, semantic: boolean): Promise<void> {
    const embedded = index.patterns.filter(pattern => (pattern.embedding?.length ?? 0) > 0).length;
    await writeStatus(cwd, {
        structural: 'ready',
        graph: 'ready',
        semantic: !semantic ? 'disabled' : embedded > 0 ? 'ready' : 'degraded',
        ...(semantic && embedded === 0 ? { message: 'Local embedding model unavailable; text matching remains active.' } : {}),
        updatedAt: new Date().toISOString(),
    });
}

export async function getAutomaticIndexStatus(cwd: string): Promise<AutomaticIndexStatus> {
    try {
        return await fs.readJson(statusPath(cwd)) as AutomaticIndexStatus;
    } catch {
        // No status yet is not an opt-out: only `rigour index --no-semantic` records 'disabled'.
        return {
            structural: 'missing',
            graph: 'missing',
            semantic: 'warming',
            updatedAt: new Date().toISOString(),
        };
    }
}

async function enrichSemantic(cwd: string, index: PatternIndex): Promise<void> {
    const indexPath = getDefaultIndexPath(cwd);
    try {
        await writeStatus(cwd, {
            structural: 'ready', graph: 'ready', semantic: 'warming', updatedAt: new Date().toISOString(),
        });
        const enriched = await new PatternIndexer(cwd, { useEmbeddings: true }).enrichIndex(index);
        const latest = await loadPatternIndex(indexPath) ?? index;
        const merged = mergeSemanticEmbeddings(latest, enriched);
        const embedded = merged.patterns.filter((pattern) => (pattern.embedding?.length ?? 0) > 0).length;
        await savePatternIndex(merged, indexPath);
        await writeStatus(cwd, {
            structural: 'ready',
            graph: 'ready',
            semantic: embedded > 0 ? 'ready' : 'degraded',
            message: embedded > 0 ? `${embedded} patterns enriched` : 'Local embedding model unavailable; text matching remains active.',
            updatedAt: new Date().toISOString(),
        });
    } catch (error) {
        await writeStatus(cwd, {
            structural: 'ready',
            graph: 'ready',
            semantic: 'degraded',
            message: error instanceof Error ? error.message : String(error),
            updatedAt: new Date().toISOString(),
        });
    } finally {
        enrichmentJobs.delete(path.resolve(cwd));
    }
}

function startEnrichment(cwd: string, index: PatternIndex): void {
    const key = path.resolve(cwd);
    if (enrichmentJobs.has(key)) return;
    const job = enrichSemantic(cwd, index);
    enrichmentJobs.set(key, job);
}

export async function ensureAutomaticIndex(
    cwd: string,
    options: { backgroundSemantic?: boolean } = {},
): Promise<PatternIndex> {
    await seedIndex(cwd).catch(() => false); // a new worktree starts from another one's; failing that, from nothing
    const indexPath = getDefaultIndexPath(cwd);
    const existing = await loadPatternIndex(indexPath);
    const indexer = new PatternIndexer(cwd, { useEmbeddings: false });
    const index = existing ?? await indexer.buildIndex();
    if (!assertOwnRepository(cwd)) return index; // another profile's repository: indexed for this call, never kept

    if (!existing) await savePatternIndex(index, indexPath);
    if (!(await fs.pathExists(localStatePath(cwd, 'dependency-graph.json')))) {
        await buildDependencyGraph(cwd, index);
    }

    const hasEmbeddings = hasCurrentEmbeddings(index);
    await writeStatus(cwd, {
        structural: 'ready',
        graph: 'ready',
        semantic: hasEmbeddings ? 'ready' : options.backgroundSemantic === false ? 'disabled' : 'warming',
        updatedAt: new Date().toISOString(),
    });
    if (!hasEmbeddings && options.backgroundSemantic !== false) startEnrichment(cwd, index);
    return index;
}

/** The most files a refresh reads again: a pull, not a branch switch across half the repository. */
const REFRESH_FILES = 200;

/**
 * Brings the index up to date with files that changed outside an agent's edits (a pull, a teammate's branch, a person's
 * editor), before a session's briefing reads it: those written since each was indexed, by file time, without reading the
 * rest. Returns how many were read again; 0 when there is no index (an explicit setup or the first edit builds it) or
 * too many changed (`rigour index` rebuilds it). No embedding is computed here: that is left to the next edit.
 */
export async function refreshAutomaticIndex(cwd: string): Promise<number> {
    await seedIndex(cwd).catch(() => false);
    const indexPath = getDefaultIndexPath(cwd);
    if (!(await fs.pathExists(indexPath)) || !assertOwnRepository(cwd)) return 0;
    const existing = await loadPatternIndex(indexPath);
    if (!existing?.files || !existing.patterns) return 0;
    const listed = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd, encoding: 'utf8', timeout: 5000, maxBuffer: 64 * 1024 * 1024 });
    if (listed.status !== 0) return 0;
    const indexer = new PatternIndexer(cwd, { useEmbeddings: false });
    const indexedAt = new Map(existing.files.map(f => [f.path.split(path.sep).join('/'), Date.parse(f.indexedAt) || 0]));
    const present = new Set<string>(listed.stdout.split('\0').filter(Boolean));
    const changed = [...present].filter(file => {
        try {
            const at = indexedAt.get(file);
            return fs.statSync(path.join(cwd, file)).mtimeMs > (at ?? 0) && (at !== undefined || indexer.covers(file));
        } catch {
            return indexedAt.has(file); // deleted, not yet staged
        }
    });
    changed.push(...[...indexedAt.keys()].filter(file => !present.has(file)));
    if (!changed.length || changed.length > REFRESH_FILES) return 0;
    await savePatternIndex(await indexer.updateFiles(existing, changed), indexPath);
    return changed.length;
}

export async function updateAutomaticIndexForFiles(cwd: string, changedFiles: string[]): Promise<{ index: PatternIndex; affectedFiles: string[] }> {
    const normalizedChangedFiles = projectRelativeFiles(cwd, changedFiles);
    const existing = await loadPatternIndex(getDefaultIndexPath(cwd));
    if (!existing || !assertOwnRepository(cwd)) return { index: await ensureAutomaticIndex(cwd), affectedFiles: normalizedChangedFiles };
    const previousStatus = await getAutomaticIndexStatus(cwd);
    let graph: DependencyGraph | null = null;
    try { graph = await fs.readJson(localStatePath(cwd, 'dependency-graph.json')); } catch { /* baseline below */ }
    const affectedFiles = graph ? affectedDependents(graph, normalizedChangedFiles) : normalizedChangedFiles;
    const indexer = new PatternIndexer(cwd, { useEmbeddings: false });
    const index = await indexer.updateFiles(existing, affectedFiles);
    await savePatternIndex(index, getDefaultIndexPath(cwd));
    if (graph) await updateDependencyGraph(cwd, index, graph, affectedFiles);
    else await buildDependencyGraph(cwd, index);
    await writeStatus(cwd, {
        structural: 'ready', graph: 'ready',
        semantic: hasCurrentEmbeddings(index)
            ? 'ready'
            : previousStatus.semantic === 'disabled' ? 'disabled' : 'warming',
        message: `${normalizedChangedFiles.length} changed file(s); ${affectedFiles.length} affected file(s) refreshed without a full scan.`,
        updatedAt: new Date().toISOString(),
    });
    if (previousStatus.semantic !== 'disabled') startEnrichment(cwd, index);
    return { index, affectedFiles };
}
