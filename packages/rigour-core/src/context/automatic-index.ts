import fs from 'fs-extra';
import path from 'path';
import { addChanges, applyChanges } from '../pattern-index/index-changes.js';
import { foldIsDue, getDefaultIndexPath, holdsFile, indexHead, isCurrentIndex, readIndex, savePatternIndex } from '../pattern-index/index-store.js';
import { gitFiles, isSource } from '../pattern-index/indexed-files.js';
import { PatternIndexer } from '../pattern-index/indexer.js';
import type { PatternIndex } from '../pattern-index/types.js';
import { meaningIsKept, withVectors } from '../pattern-index/vectors.js';
import { assertOwnRepository } from '../utils/profile.js';
import { affectedDependents, currentDependencyGraph, updateDependencyGraph } from './dependency-graph.js';
import { catchUpInBackground } from './catch-up.js';
import { embedInBackground } from './embed-job.js';
import { getAutomaticIndexStatus, writeStatus } from './index-status.js';
import { seedIndex } from './seed-index.js';

export { getAutomaticIndexStatus, recordIndexChoice, type AutomaticIndexStatus, type SemanticIndexStatus } from './index-status.js';

function projectRelativeFiles(cwd: string, files: string[]): string[] {
    const root = path.resolve(cwd);
    return files.flatMap(file => {
        const relative = path.relative(root, path.resolve(root, file));
        if (!relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return [];
        return [relative.split(path.sep).join('/')];
    });
}

/** The index as this version reads the code: one an earlier version wrote holds fewer files and no methods, and is read again whole, once. */
async function upgraded(cwd: string, existing: PatternIndex): Promise<PatternIndex> {
    if (isCurrentIndex(existing)) return existing;
    return readWhole(cwd, existing);
}

async function readWhole(cwd: string, existing: PatternIndex): Promise<PatternIndex> {
    const now = new Date().toISOString();
    const read = await new PatternIndexer(cwd, { useEmbeddings: false }).updateIndex(existing);
    // Every file was just looked at: one written again with the text it had must not count as changed for ever.
    const index = { ...read, files: read.files.map(file => ({ ...file, indexedAt: now })) };
    if (!assertOwnRepository(cwd)) return index;
    await savePatternIndex(index, getDefaultIndexPath(cwd));
    await currentDependencyGraph(cwd, index);
    return index;
}

export async function ensureAutomaticIndex(
    cwd: string,
    options: { backgroundSemantic?: boolean } = {},
): Promise<PatternIndex> {
    await seedIndex(cwd).catch(() => false); // a new worktree starts from another one's; failing that, from nothing
    const indexPath = getDefaultIndexPath(cwd);
    const existing = readIndex(indexPath);
    const index = existing ? await upgraded(cwd, existing) : await new PatternIndexer(cwd, { useEmbeddings: false }).buildIndex();
    if (!assertOwnRepository(cwd)) return index; // another profile's repository: indexed for this call, never kept

    if (!existing) await savePatternIndex(index, indexPath);
    await currentDependencyGraph(cwd, index);
    const embeds = options.backgroundSemantic !== false && (await getAutomaticIndexStatus(cwd)).semantic !== 'disabled';
    await writeStatus(cwd, !embeds ? 'disabled' : meaningIsKept(indexPath) ? 'ready' : 'warming');
    if (embeds) await embedInBackground(cwd);
    return withVectors(index, indexPath);
}

/** Writes the index whole when enough was read again since it last was, with what depends on what; not when another process just did. */
async function foldWhenDue(cwd: string): Promise<void> {
    const indexPath = getDefaultIndexPath(cwd);
    if (!foldIsDue(indexPath)) return;
    const index = readIndex(indexPath);
    if (!index?.files || indexHead(indexPath)?.id !== index.id) return;
    await savePatternIndex(index, indexPath);
    await currentDependencyGraph(cwd, index);
}

/**
 * Takes an agent's edit into the index: the edited files are read again and added beside it (index-changes.ts), so the
 * hook that waits for this pays for those files alone. The first edit where there is no index of this version builds one.
 */
export async function indexEditedFiles(cwd: string, editedFiles: string[]): Promise<void> {
    if (!assertOwnRepository(cwd)) return;
    const indexPath = getDefaultIndexPath(cwd);
    const head = indexHead(indexPath);
    if (!head || !isCurrentIndex(head)) {
        await updateAutomaticIndexForFiles(cwd, editedFiles);
        return;
    }
    addChanges(indexPath, await new PatternIndexer(cwd).readChanges(editedFiles, file => holdsFile(indexPath, file)));
    await foldWhenDue(cwd);
}

/** The most files a refresh reads again: a pull, not a branch switch across half the repository. */
const REFRESH_FILES = 200;

/**
 * Brings the index up to date with files that changed outside an agent's edits (a pull, a teammate's branch, a person's
 * editor), before a session's briefing reads it: those written since each was indexed, by file time, without reading the
 * rest. Returns how many were read again; 0 when there is no index (an explicit setup or the first edit builds it) or
 * too many changed, which a process of its own then reads (catch-up.ts). An index an earlier version wrote is read again whole, once. The
 * vectors its new entries lack are made in the background, for the next briefing.
 */
export async function refreshAutomaticIndex(cwd: string): Promise<number> {
    await seedIndex(cwd).catch(() => false);
    const indexPath = getDefaultIndexPath(cwd);
    if (!indexHead(indexPath) || !assertOwnRepository(cwd)) return 0;
    const existing = readIndex(indexPath);
    if (!existing?.files || !existing.patterns) return 0;
    let count = 0;
    if (!isCurrentIndex(existing)) count = (await upgraded(cwd, existing)).files.length;
    else {
        const indexer = new PatternIndexer(cwd, { useEmbeddings: false });
        const changed = changedSinceIndexed(cwd, existing, indexer);
        if (changed.length <= REFRESH_FILES) {
            addChanges(indexPath, await indexer.readChanges(changed, holderOf(existing)));
            count = changed.length;
        } else {
            catchUpInBackground(cwd);
        }
        await foldWhenDue(cwd);
    }
    await embedInBackground(cwd);
    return count;
}

/** Reads every file whose text changed since the index was made, however many: the work of the process catch-up.ts starts. */
export async function catchUpIndex(cwd: string): Promise<void> {
    const existing = readIndex(getDefaultIndexPath(cwd));
    if (!existing?.files || !existing.patterns) return;
    await readWhole(cwd, existing);
    await embedInBackground(cwd);
}

function holderOf(index: PatternIndex): (file: string) => boolean {
    const files = new Set(index.files.map(f => f.path));
    return file => files.has(file);
}

/** The files written, added or deleted since the index read them, by file time; none outside a git repository. */
function changedSinceIndexed(cwd: string, { files }: PatternIndex, indexer: PatternIndexer): string[] {
    const listed = gitFiles(cwd);
    if (!listed) return [];
    const indexedAt = new Map(files.map(f => [f.path, f.indexedAt]));
    const present = new Set(listed);
    const changed = listed.filter(file => {
        const at = indexedAt.get(file);
        return at === undefined ? indexer.covers(file) && isSource(path.join(cwd, file)) : writtenSince(path.join(cwd, file), at);
    });
    return [...changed, ...[...indexedAt.keys()].filter(file => !present.has(file))];
}

/** Whether a file was written since, or is gone (deleted, not yet staged). */
function writtenSince(file: string, indexedAt: string): boolean {
    try {
        const { mtimeMs, ctimeMs } = fs.statSync(file);
        return Math.max(mtimeMs, ctimeMs) > (Date.parse(indexedAt) || 0); // one moved here or unpacked keeps an old time of writing
    } catch {
        return true;
    }
}

/** The index as the files stand now, for one reader: the kept one brought up to date, or built where there is none. Nothing is written. */
export async function indexInMemory(cwd: string): Promise<PatternIndex> {
    const indexer = new PatternIndexer(cwd, { useEmbeddings: false });
    const kept = readIndex(getDefaultIndexPath(cwd));
    if (!kept?.files || !kept.patterns || !isCurrentIndex(kept)) return indexer.buildIndex();
    return indexer.updateFiles(kept, changedSinceIndexed(cwd, kept, indexer));
}

/**
 * Takes changed files into the index and returns it, without its vectors, with the files that depend on them: for a
 * caller that says what changed. An edit's hook needs neither and calls indexEditedFiles. A dependent is only marked as
 * seen, since what it declares has not changed, unless it was written since it was read.
 */
export async function updateAutomaticIndexForFiles(cwd: string, changedFiles: string[]): Promise<{ index: PatternIndex; affectedFiles: string[] }> {
    const files = projectRelativeFiles(cwd, changedFiles);
    const indexPath = getDefaultIndexPath(cwd);
    const kept = readIndex(indexPath);
    if (!kept?.files || !assertOwnRepository(cwd)) return { index: await ensureAutomaticIndex(cwd), affectedFiles: files };
    const existing = await upgraded(cwd, kept);
    const graph = await currentDependencyGraph(cwd, existing);
    const affectedFiles = affectedDependents(graph, files);
    const affected = new Set(affectedFiles);
    const written = existing.files.filter(f => affected.has(f.path) && writtenSince(path.join(cwd, f.path), f.indexedAt)).map(f => f.path);
    const changes = await new PatternIndexer(cwd, { useEmbeddings: false }).readChanges([...files, ...written], holderOf(existing));
    addChanges(indexPath, changes);
    const now = new Date().toISOString();
    const updated = applyChanges(existing, changes);
    const index = { ...updated, lastUpdated: now, files: updated.files.map(f => (affected.has(f.path) ? { ...f, indexedAt: now } : f)) };
    await updateDependencyGraph(cwd, index, graph, files);
    await foldWhenDue(cwd);
    const { semantic } = await getAutomaticIndexStatus(cwd);
    await writeStatus(cwd, semantic === 'disabled' ? 'disabled' : meaningIsKept(indexPath) ? 'ready' : 'warming', { message: `${files.length} changed file(s); ${affectedFiles.length} affected file(s) refreshed without a full scan.` });
    await embedInBackground(cwd);
    return { index, affectedFiles };
}
