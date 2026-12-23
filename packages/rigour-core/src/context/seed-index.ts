/**
 * The first index of a new worktree: taken from another checkout of the same repository, with only the files that
 * differ read again, and with the vectors the on-device model made for the rest. Building one from nothing reads every
 * file, and embedding it takes minutes; until then an agent there is told nothing about the code that exists.
 */
import fs from 'fs';
import path from 'path';
import { getDefaultIndexPath, readIndex, savePatternIndex } from '../pattern-index/index-store.js';
import { PatternIndexer } from '../pattern-index/indexer.js';
import type { PatternIndex } from '../pattern-index/types.js';
import { vectorsPath } from '../pattern-index/vectors.js';
import { assertOwnRepository } from '../utils/profile.js';
import { linkedWorktrees, repositoryOf } from '../utils/worktrees.js';
import { writeWhole } from '../utils/write-whole.js';
import { updateDependencyGraph, type DependencyGraph } from './dependency-graph.js';

const GRAPH = 'dependency-graph.json';
const STATUS = 'index-status.json';

/** Gives the checkout an index from another one's, when it has none; false when there is nothing to take it from. */
export async function seedIndex(cwd: string): Promise<boolean> {
    const target = getDefaultIndexPath(cwd);
    if (fs.existsSync(target)) return false;
    const from = newestIndex(cwd);
    if (!from || !assertOwnRepository(cwd)) return false;
    const other = readIndex(from);
    if (!other?.files || !other.patterns) return false;
    const now = new Date().toISOString(); // before the files are read: one written meanwhile is read again next time
    const index = await new PatternIndexer(cwd, { useEmbeddings: false }).updateIndex(other);
    // Every file was just read: by the other checkout's times, each file of a new worktree would look changed since.
    const files = index.files.map(file => ({ ...file, indexedAt: now }));
    await savePatternIndex({ ...index, files }, target);
    keepVectors(from, target);
    await seedGraph(cwd, path.dirname(from), index, other);
    seedStatus(path.dirname(from), path.dirname(target));
    return true;
}

/** The index written last among the repository's other checkouts, for the same folder of it. */
function newestIndex(cwd: string): string | undefined {
    const repository = repositoryOf(cwd);
    if (!repository) return undefined;
    const { common, here, inside } = repository;
    const written = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    return [common, ...linkedWorktrees(common).map(place => place.gitDir)].filter(gitDir => gitDir !== here.gitDir)
        .map(gitDir => path.join(gitDir, 'rigour', ...(inside ? ['in', inside] : []), path.basename(getDefaultIndexPath(cwd))))
        .filter(file => written(file) > 0).sort((a, b) => written(b) - written(a))[0];
}

/** Each vector is kept by the text it was made from, so all of them serve here too; an index of an earlier version carried its own. */
function keepVectors(from: string, to: string): void {
    if (fs.existsSync(vectorsPath(to))) return;
    try {
        writeWhole(vectorsPath(to), fs.readFileSync(vectorsPath(from), 'utf8'));
    } catch {
        // none made there: search goes by words until they are made here
    }
}

/** Which file imports which, from the other checkout's, for the files that differ only; an edit builds it where there is none. */
async function seedGraph(cwd: string, from: string, index: PatternIndex, other: PatternIndex): Promise<void> {
    let graph: DependencyGraph;
    try {
        graph = JSON.parse(fs.readFileSync(path.join(from, GRAPH), 'utf8'));
    } catch {
        return;
    }
    const hashes = new Map(other.files.map(file => [file.path, file.hash]));
    await updateDependencyGraph(cwd, index, graph, index.files.filter(file => hashes.get(file.path) !== file.hash).map(file => file.path));
}

/** Whether search by meaning is on there: a person who switched it off meant the repository. */
function seedStatus(from: string, to: string): void {
    try {
        const { message: _then, embeddingSince: _there, ...status } = JSON.parse(fs.readFileSync(path.join(from, STATUS), 'utf8'));
        writeWhole(path.join(to, STATUS), JSON.stringify({ ...status, updatedAt: new Date().toISOString() }, null, 2));
    } catch {
        // none there: the next edit writes one
    }
}
