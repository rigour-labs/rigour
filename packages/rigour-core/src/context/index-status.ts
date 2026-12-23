/** What automatic indexing last did in this checkout, and whether the person turned search by meaning off (index-status.json). */
import fs from 'fs-extra';
import type { PatternIndex } from '../pattern-index/types.js';
import { localStatePath } from '../utils/local-state.js';
import { assertOwnRepository } from '../utils/profile.js';
import { writeWhole } from '../utils/write-whole.js';

export type SemanticIndexStatus = 'disabled' | 'warming' | 'ready' | 'degraded';

export interface AutomaticIndexStatus {
    structural: 'missing' | 'ready' | 'degraded';
    graph: 'missing' | 'ready' | 'degraded';
    semantic: SemanticIndexStatus;
    message?: string;
    /** When the process now making the vectors was started. */
    embeddingSince?: string;
    updatedAt: string;
}

function statusPath(cwd: string): string {
    return localStatePath(cwd, 'index-status.json');
}

/** Records that the index is there, and how its search by meaning stands. A run under way stays recorded until it ends. */
export async function writeStatus(cwd: string, semantic: SemanticIndexStatus, more: Pick<AutomaticIndexStatus, 'message' | 'embeddingSince'> = {}): Promise<void> {
    if (!assertOwnRepository(cwd)) return;
    const embeddingSince = more.embeddingSince ?? (await getAutomaticIndexStatus(cwd)).embeddingSince;
    writeWhole(statusPath(cwd), JSON.stringify({ structural: 'ready', graph: 'ready', semantic, ...(more.message ? { message: more.message } : {}), ...(embeddingSince ? { embeddingSince } : {}), updatedAt: new Date().toISOString() } satisfies AutomaticIndexStatus, null, 2));
}

export const MODEL_UNAVAILABLE = 'Local embedding model unavailable; text matching remains active.';

/**
 * What an explicit `rigour index` (CLI or MCP) chose, so automatic indexing and Studio's health
 * agree with it: 'disabled' for --no-semantic, else ready or degraded by what was embedded.
 */
export async function recordIndexChoice(cwd: string, index: PatternIndex, semantic: boolean): Promise<void> {
    if (!semantic) await writeStatus(cwd, 'disabled');
    else if (index.patterns.some(pattern => pattern.embedding?.length)) await writeStatus(cwd, 'ready');
    else await writeStatus(cwd, 'degraded', { message: MODEL_UNAVAILABLE });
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
