/**
 * Local Project Memory — the hybrid intelligence layer.
 *
 * Before deep scan: checks local SQLite for known patterns in this project.
 * After any scan: stores verified findings and reinforces patterns.
 * Counts are per repository and stay on the machine; replayed findings are limited to files
 * unchanged since the scan that found them.
 */
import path from 'path';
import type { Failure } from '../types/index.js';
import type { DeepFinding } from '../inference/types.js';
import { openDatabase } from './db.js';
import { insertScan, getRecentScans } from './scans.js';
import { insertFindings, getDeepFindings } from './findings.js';
import { reinforcePattern, getStrongPatterns, getHardRules, decayPatterns } from './patterns.js';
import { Logger } from '../utils/logger.js';
import { getRepositoryId } from './lessons.js';
import fs from 'fs-extra';
import { assertOwnRepository } from '../utils/profile.js';

/** Minimum pattern strength to produce instant findings (skip LLM). */
const INSTANT_MATCH_THRESHOLD = 0.7;

/** Max local findings to inject per scan (avoid flooding). */
const MAX_LOCAL_FINDINGS = 15;

/** Min confidence to reuse a past finding from local memory. */
const MIN_REUSE_CONFIDENCE = 0.7;

/**
 * Build a map of relative file path → known issues from past findings.
 */
async function fileModifiedAt(cwd: string, relPath: string): Promise<number | undefined> {
    try {
        return (await fs.stat(path.join(cwd, relPath))).mtimeMs;
    } catch {
        return undefined;
    }
}

function buildFileIssueMap(recentFindings: any[]): Map<string, any[]> {
    const map = new Map<string, any[]>();
    for (const f of recentFindings) {
        const existing = map.get(f.file) || [];
        existing.push(f);
        map.set(f.file, existing);
    }
    return map;
}

/**
 * Pre-scan: check local SQLite for known patterns → produce instant findings.
 * Returns findings that match known project patterns, WITHOUT model inference.
 *
 * @param cwd     - Absolute project root path
 * @param fileList - Relative file paths (from FileFacts.path or globby)
 */
export async function checkLocalPatterns(
    cwd: string,
    fileList: string[],
): Promise<DeepFinding[]> {
    const db = await openDatabase();
    if (!db) return [];

    // The repository's identity (its remote, else its path), never the folder name: two
    // checkouts called `api` are different projects.
    const repoName = await getRepositoryId(cwd);
    const findings: DeepFinding[] = [];

    try {
        const patterns = await getStrongPatterns(db, repoName, INSTANT_MATCH_THRESHOLD);
        if (patterns.length === 0) return [];

        // Include both AST and LLM findings from history
        const recentFindings = await getDeepFindings(db, repoName, 200);
        if (recentFindings.length === 0) return [];

        const fileIssueMap = buildFileIssueMap(recentFindings);

        // fileList contains relative paths — match directly against DB (also relative)
        const seen = new Set<string>();
        for (const relPath of fileList) {
            const known = fileIssueMap.get(relPath);
            if (!known) continue;
            const modifiedAt = await fileModifiedAt(cwd, relPath);

            for (const issue of known) {
                if ((issue.confidence ?? 0) < MIN_REUSE_CONFIDENCE) continue;
                // A finding still holds only while its file is the one it was found in: an edit
                // since that scan may be the fix, and replaying it would report fixed code.
                if (modifiedAt === undefined || modifiedAt > Number(issue.scan_time)) continue;
                const key = `${issue.line}:${issue.category}:${issue.description}`;
                if (seen.has(`${relPath}:${key}`)) continue;
                seen.add(`${relPath}:${key}`);

                const matchingPattern = patterns.find(
                    (p: any) => p.pattern === issue.category && p.strength >= INSTANT_MATCH_THRESHOLD
                );
                if (!matchingPattern) continue;

                findings.push({
                    category: issue.category,
                    severity: issue.severity || 'medium',
                    file: relPath,
                    line: issue.line ?? undefined,
                    description: `[Local Memory] ${issue.description}`,
                    suggestion: issue.suggestion || 'Review this known issue.',
                    confidence: Math.min(matchingPattern.strength, issue.confidence ?? 0.5),
                });

                if (findings.length >= MAX_LOCAL_FINDINGS) break;
            }
            if (findings.length >= MAX_LOCAL_FINDINGS) break;
        }
    } catch (error) {
        Logger.warn(`Local memory check failed: ${error}`);
    } finally {
        await db?.close();
    }

    return findings;
}

/**
 * Post-scan: persist findings and reinforce patterns.
 * Uses a transaction for atomicity.
 * Called after every scan (check, scan, scan --deep).
 */
export async function persistAndReinforce(
    cwd: string,
    report: { status: string; failures: Failure[]; stats: any },
    meta?: { deepTier?: string; deepModel?: string },
): Promise<void> {
    if (!assertOwnRepository(cwd)) return;
    const db = await openDatabase();
    if (!db) return;

    // The repository's identity (its remote, else its path), never the folder name: two
    // checkouts called `api` are different projects.
    const repoName = await getRepositoryId(cwd);

    try {
        const scanId = await insertScan(db, cwd, repoName, report as any, meta);

        if (scanId && report.failures.length > 0) {
            await insertFindings(db, cwd, scanId, report.failures);
        }

        // One reinforcement per category per scan: five findings of one kind in one scan are
        // one observation of that kind, not five.
        const byCategory = new Map<string, Failure>();
        for (const f of report.failures) {
            const category = f.category || f.id;
            if (!byCategory.has(category)) byCategory.set(category, f);
        }
        for (const [category, f] of byCategory) {
            const source: 'ast' | 'llm' = f.source === 'llm' ? 'llm' : 'ast';
            await reinforcePattern(
                db, repoName, category,
                `${f.title}: ${f.details?.substring(0, 120)}`,
                source,
            );
        }

        await decayPatterns(db, repoName, 30);

        Logger.info(
            `Local memory: stored ${report.failures.length} findings, ` +
            `reinforced ${byCategory.size} patterns`
        );
    } catch (error) {
        Logger.warn(`Local memory persist failed: ${error}`);
    } finally {
        await db?.close();
    }
}

/**
 * Get project learning stats (for display in scan output).
 */
export async function getProjectStats(cwd: string): Promise<ProjectStats | null> {
    const db = await openDatabase();
    if (!db) return null;

    // The repository's identity (its remote, else its path), never the folder name: two
    // checkouts called `api` are different projects.
    const repoName = await getRepositoryId(cwd);

    try {
        const scans = await getRecentScans(db, repoName, 100);
        const patterns = await getStrongPatterns(db, repoName, 0.3);
        const hardRules = await getHardRules(db, repoName);

        return {
            totalScans: scans.length,
            learnedPatterns: patterns.length,
            hardRules: hardRules.length,
            topPatterns: patterns.slice(0, 5).map(p => ({
                name: p.pattern,
                strength: p.strength,
                timesSeen: p.times_seen,
            })),
        };
    } catch {
        return null;
    } finally {
        await db?.close();
    }
}

export interface ProjectStats {
    totalScans: number;
    learnedPatterns: number;
    hardRules: number;
    topPatterns: Array<{ name: string; strength: number; timesSeen: number }>;
}
