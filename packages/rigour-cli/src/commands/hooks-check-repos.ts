/**
 * The edit hook, per repository: an agent session can edit files in several repositories, and
 * each file is checked against, and recorded in, the repository it belongs to.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { recheckOpenFindings, recordFixLessons, recordReviewOutcome, runHookChecker, type Failure, type HookCheckerResult } from '@rigour-labs/core';
import { hookProfileConflict } from '@rigour-labs/core/profile';
import { filesWrittenSince } from './shell-writes.js';

/** Findings about the write or the file's size, not a defect in the code: never stories. */
const NOT_CODE = new Set(['file-guard', 'agent-scope', 'hook-timeout', 'file-size']);

/** Files grouped by the git repository that holds them; a file outside any repository stays with `cwd`. */
export function groupFilesByRepo(cwd: string, files: string[]): Array<{ root: string; files: string[] }> {
    const rootOf = new Map<string, string>();
    const groups = new Map<string, string[]>();
    for (const file of files) {
        // Real paths on both sides: on Windows git prints C:/Users/name/… while Node may hold the
        // short C:\Users\NAME~1\… form, and a relative path between the two is nonsense.
        const abs = path.join(realDir(path.dirname(path.resolve(cwd, file))), path.basename(file));
        const dir = path.dirname(abs);
        if (!rootOf.has(dir)) {
            const top = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
            rootOf.set(dir, top.status === 0 ? realDir(top.stdout.trim()) : realDir(cwd));
        }
        const root = rootOf.get(dir)!;
        groups.set(root, [...(groups.get(root) ?? []), path.relative(root, abs).split(path.sep).join('/')]);
    }
    return [...groups].map(([root, grouped]) => ({ root, files: grouped }));
}

/** One repository's files checked by the edit hook; `foreign` says why its checks and records were not this run's to make. */
export interface RepoCheck { root: string; files: string[]; result: HookCheckerResult; foreign?: string }

/**
 * Checks each repository's files. A repository of another profile than the one this run applied gets only the checks
 * that need nothing but the files (protected paths, credentials and the other security patterns), with the verdict a
 * run under its own profile gives them, and none of the records (its findings, lessons, sync, baseline): those would
 * land in this profile's home. A credential found there still blocks.
 */
export async function checkRepositories(cwd: string, files: string[], options: { timeout_ms: number; agentId?: string; session?: string }): Promise<RepoCheck[]> {
    return Promise.all(groupFilesByRepo(cwd, files).map(async group => {
        const foreign = hookProfileConflict(group.root);
        const result = await runHookChecker({ cwd: group.root, files: group.files, ...options, ...(foreign ? { stateless: true } : {}) });
        return { ...group, result, ...(foreign ? { foreign } : {}) };
    }));
}

/** The most files, and the largest file, checked of what a shell call wrote into another profile's repository. */
const SHELL_FILES_MAX = 200;
const SHELL_FILE_MAX_BYTES = 1024 * 1024;

/**
 * For a shell call into a repository of another profile: the files it wrote (changed since the call started, as the hook
 * before it recorded), at most SHELL_FILES_MAX, each under SHELL_FILE_MAX_BYTES, to be checked statelessly. Says what
 * is checked, and when the start was not recorded, that nothing could be.
 */
export function foreignShellWrites(repo: string, call: string | undefined): string[] {
    const written = call ? filesWrittenSince(repo, call) : undefined;
    if (written === undefined) {
        process.stderr.write(`[rigour] A shell call changed ${repo}, of another profile; when it started was not recorded, so what it wrote was not checked.\n`);
        return [];
    }
    const small = written.filter(file => {
        try {
            return fs.statSync(file).size <= SHELL_FILE_MAX_BYTES;
        } catch {
            return false;
        }
    });
    const files = small.slice(0, SHELL_FILES_MAX);
    const left = written.length - files.length;
    process.stderr.write(`[rigour] A shell call wrote ${written.length} file(s) in ${repo}, of another profile: ${files.length} checked for credentials and protected paths only${left ? `; ${left} not (too many, or over 1 MB)` : ''}.\n`);
    return files;
}

/** The code findings of one hook run, as review findings: what fix capture and stories need. */
export function hookFindings(result: HookCheckerResult): Failure[] {
    return result.failures
        .filter(f => f.file && !NOT_CODE.has(f.gate))
        .map(f => ({ id: f.gate, title: f.message, details: f.message, severity: f.severity, files: [f.file], ...(f.line ? { line: f.line } : {}) }) as Failure);
}

/** Open what this edit introduced and resolve what it fixed; fixes become stories and lessons. */
export async function recordEditCatches(root: string, result: HookCheckerResult, files: string[]): Promise<void> {
    // After an upgrade, what the old checks reported on earlier edits is checked again by these: never credited as a fix.
    await recheckEditFindings(root).catch(() => undefined);
    const capture = recordReviewOutcome(root, hookFindings(result), files, 'edit');
    await recordFixLessons(root, capture.fixes).catch(() => undefined); // learning never blocks an edit
}

/** Re-checks the per-edit findings another version of the checks opened (with `all`, every open one), with this version's checks (agent-fixes.ts). */
export function recheckEditFindings(root: string, all = false): Promise<{ closed: number; kept: number }> {
    return recheckOpenFindings(root, 'edit', async files => hookFindings(await runHookChecker({ cwd: root, files: files.map(f => path.join(root, f)) })), all);
}

/** The directory's real, long-form path; the path as given when it cannot be resolved (deleted, for example). */
function realDir(dir: string): string {
    try {
        return fs.realpathSync.native(dir);
    } catch {
        return path.resolve(dir);
    }
}
