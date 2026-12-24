/**
 * Health of the pattern index (patterns.json in the local state, utils/local-state.ts): present, readable, fresh.
 */

import fs from 'fs-extra';
import path from 'path';
import { changesPath } from '../pattern-index/index-changes.js';
import { getDefaultIndexPath, readIndex } from '../pattern-index/index-store.js';

export interface IndexHealthReport {
    indexPath: string;
    exists: boolean;
    lastUpdated?: string;
    ageMs?: number;
    isStale: boolean;
    staleThresholdMs: number;
    totalPatterns?: number;
    totalFiles?: number;
    message: string;
}

const DEFAULT_STALE_MS = 24 * 60 * 60 * 1000;

/**
 * Check patterns.json freshness relative to the project directory.
 */
export async function getIndexHealth(cwd: string, staleThresholdMs = DEFAULT_STALE_MS): Promise<IndexHealthReport> {
    const resolved = path.resolve(cwd);
    const indexPath = getDefaultIndexPath(resolved);

    if (!await fs.pathExists(indexPath)) {
        return {
            indexPath,
            exists: false,
            isStale: true,
            staleThresholdMs,
            message: 'patterns.json not found — run pattern index build',
        };
    }

    // As fresh as the last file read again, which is written beside it.
    const writtenAt = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    const ageMs = Date.now() - Math.max(writtenAt(indexPath), writtenAt(changesPath(indexPath)));
    const index = readIndex(indexPath);

    if (!index) {
        return {
            indexPath,
            exists: true,
            ageMs,
            isStale: true,
            staleThresholdMs,
            message: 'patterns.json is malformed',
        };
    }

    const isStale = ageMs > staleThresholdMs;
    return {
        indexPath,
        exists: true,
        lastUpdated: index.lastUpdated,
        ageMs,
        isStale,
        staleThresholdMs,
        totalPatterns: index.stats?.totalPatterns,
        totalFiles: index.stats?.totalFiles,
        message: isStale
            ? `Index is stale (${Math.round(ageMs / 3600000)}h old)`
            : 'Index is fresh',
    };
}
