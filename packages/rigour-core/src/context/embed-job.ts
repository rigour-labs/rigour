/**
 * The index's vectors, made in a process of their own: loading the model takes a second and a first run minutes, which
 * neither an edit's hook nor a briefing can wait for. Started where the index was built or brought up to date.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { changesPath } from '../pattern-index/index-changes.js';
import { getDefaultIndexPath, readIndex } from '../pattern-index/index-store.js';
import { PatternIndexer } from '../pattern-index/indexer.js';
import { locateTransformers } from '../pattern-index/semantic-runtime.js';
import { saveVectors, vectorsPath, withVectors } from '../pattern-index/vectors.js';
import { assertOwnRepository } from '../utils/profile.js';
import { getAutomaticIndexStatus, MODEL_UNAVAILABLE, writeStatus } from './index-status.js';

/** A run this old was killed: another may start. */
const GIVEN_UP_MS = 10 * 60 * 1000;

const writtenAt = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;

/** Whether the index was written to since its vectors last were: otherwise none can be missing. */
function mayLackVectors(indexPath: string): boolean {
    return writtenAt(vectorsPath(indexPath)) < Math.max(writtenAt(indexPath), writtenAt(changesPath(indexPath)));
}

/** Starts making the vectors the index lacks, unless none can be missing, a run is under way, the model is not installed, or the person turned them off. */
export async function embedInBackground(cwd: string): Promise<void> {
    if (process.env.VITEST) return; // a test's folder is gone before a process of its own would be done with it
    if (!assertOwnRepository(cwd) || !mayLackVectors(getDefaultIndexPath(cwd))) return;
    const { semantic, embeddingSince = '' } = await getAutomaticIndexStatus(cwd);
    if (semantic === 'disabled' || Date.now() - (Date.parse(embeddingSince) || 0) < GIVEN_UP_MS) return;
    const worker = fileURLToPath(new URL('./embed-worker.js', import.meta.url));
    if (!locateTransformers() || !fs.existsSync(worker)) {
        if (semantic !== 'degraded') await writeStatus(cwd, 'degraded', { message: MODEL_UNAVAILABLE });
        return;
    }
    const child = spawn(process.execPath, [worker, cwd], { cwd, detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => undefined); // no process could be started: the next briefing tries again
    child.unref();
    await writeStatus(cwd, semantic === 'ready' ? 'ready' : 'warming', { embeddingSince: new Date().toISOString() });
}

/** Makes the vectors the index lacks and keeps them, whatever was written to the index meanwhile. */
export async function embedIndex(cwd: string): Promise<void> {
    const indexPath = getDefaultIndexPath(cwd);
    const startedAt = new Date();
    const index = readIndex(indexPath);
    if (!index?.patterns) return;
    try {
        const enriched = await new PatternIndexer(cwd, { useEmbeddings: true }).enrichIndex(withVectors(index, indexPath));
        const embedded = enriched.patterns.filter(pattern => pattern.embedding?.length).length;
        saveVectors(enriched, indexPath);
        // As of the start: what was read again since may still lack one (embedInBackground goes by the times).
        if (embedded) fs.utimesSync(vectorsPath(indexPath), startedAt, startedAt);
        await writeStatus(cwd, embedded ? 'ready' : 'degraded', { embeddingSince: '', message: embedded ? `${embedded} patterns enriched` : MODEL_UNAVAILABLE });
    } catch (error) {
        await writeStatus(cwd, 'degraded', { embeddingSince: '', message: error instanceof Error ? error.message : String(error) });
    }
}
