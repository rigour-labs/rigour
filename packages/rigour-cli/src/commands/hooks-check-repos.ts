/**
 * The edit hook, per repository: an agent session can edit files in several repositories, and
 * each file is checked against, and recorded in, the repository it belongs to.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { recheckOpenFindings, recordFixLessons, recordReviewOutcome, runHookChecker, type Failure, type HookCheckerResult } from '@rigour-labs/core';
import { hookProfileConflict } from '@rigour-labs/core/profile';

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
export async function checkRepositories(cwd: string, files: string[], options: { timeout_ms: number; agentId?: string }): Promise<RepoCheck[]> {
    return Promise.all(groupFilesByRepo(cwd, files).map(async group => {
        const foreign = hookProfileConflict(group.root);
        const result = await runHookChecker({ cwd: group.root, files: group.files, ...options, ...(foreign ? { stateless: true } : {}) });
        return { ...group, result, ...(foreign ? { foreign } : {}) };
    }));
}

/** The most files, and the largest file, a shell call's changes are scanned for when its writes cannot be told apart. */
const CHANGED_FILES_MAX = 200;
const CHANGED_FILE_MAX_BYTES = 1024 * 1024;

/**
 * A repository's changed and new files (absolute paths), for a shell call into a repository of another profile, whose
 * record of what the call wrote is that profile's: at most CHANGED_FILES_MAX, each under CHANGED_FILE_MAX_BYTES. Read
 * with git status, bounded, with no fsmonitor; `left` counts what was over a bound.
 */
function changedFiles(repo: string): { files: string[]; left: number } {
    const status = spawnSync('git', ['-c', 'core.fsmonitor=false', 'status', '--porcelain', '-z', '--untracked-files=all'], { cwd: repo, encoding: 'utf8', timeout: 5000, maxBuffer: 16 * 1024 * 1024 });
    if (status.status !== 0) return { files: [], left: 0 };
    const entries = status.stdout.split('\0');
    const paths: string[] = [];
    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (/^[RC]/.test(entry)) i++; // a rename or copy: the next entry is where it came from
        if (entry.length > 3 && !entry.slice(0, 2).includes('D')) paths.push(path.join(repo, entry.slice(3)));
    }
    const small = paths.filter(file => {
        try {
            const stat = fs.statSync(file);
            return stat.isFile() && stat.size <= CHANGED_FILE_MAX_BYTES;
        } catch {
            return false;
        }
    });
    return { files: small.slice(0, CHANGED_FILES_MAX), left: paths.length - Math.min(small.length, CHANGED_FILES_MAX) };
}

/** For a shell call into a repository of another profile: its changed files, to be checked statelessly; says what is scanned. */
export function foreignShellWrites(repo: string): string[] {
    const { files, left } = changedFiles(repo);
    process.stderr.write(`[rigour] A shell call changed ${repo}, of another profile: its ${files.length} changed file(s) are checked for credentials and protected paths only${left ? `; ${left} more (too many, or over 1 MB) are not` : ''}.\n`);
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
