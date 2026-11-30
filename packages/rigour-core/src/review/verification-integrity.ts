import { createHash } from 'node:crypto';
import { FileScanner } from '../utils/scanner.js';
import { isGeneratedSource } from './generated-files.js';
import { readGitBlobs } from '../gates/logic-drift-git-base.js';
import { candidateText, diffPath } from './verification-diff.js';
import { isTestFile } from './test-files.js';
import { testDefinitions, type Definition, type TestLocation } from './test-definitions.js';

export interface TestChange {
    change: 'skipped' | 'focused' | 'removed';
    kind: 'suite' | 'test';
    before?: TestLocation;
    after?: TestLocation;
}

export interface TestComparison {
    revisions?: { base: string; head: string };
    files: string[];
    changes: TestChange[];
    incomplete: string[];
}

const supported = (file: string) => isTestFile(file) && /\.[cm]?[jt]sx?$/.test(file);

function location({ file, line, declaration, group }: Definition): TestLocation {
    return { file, line, declaration, group };
}

/** Compare the full definitions on both sides. Consume each match once, including across files. */
function changesBetween(before: Definition[], after: Definition[], incomplete: ReadonlySet<string>): TestChange[] {
    const paired = new Map<Definition, Definition>();
    const available = new Set(after);
    const match = (key: (d: Definition) => string | undefined, unique = false) => {
        const buckets = new Map<string, Definition[]>();
        const counts = new Map<string, number>();
        for (const d of available) {
            const k = key(d);
            if (k) { const items = buckets.get(k) ?? []; items.push(d); buckets.set(k, items); }
        }
        for (const d of before) {
            const k = key(d);
            if (k && !paired.has(d)) counts.set(k, (counts.get(k) ?? 0) + 1);
        }
        for (const d of before) {
            if (paired.has(d)) continue;
            const k = key(d);
            const items = k ? buckets.get(k) : undefined;
            if (!items?.length || (unique && (items.length !== 1 || counts.get(k!) !== 1))) continue;
            const candidate = items.shift()!;
            paired.set(d, candidate);
            available.delete(candidate);
        }
    };
    match(d => JSON.stringify([d.file, d.kind, d.group, d.name, d.mode]));
    match(d => JSON.stringify([d.file, d.kind, d.group, d.name]));
    match(d => JSON.stringify([d.kind, d.group, d.name]), true);
    match(d => d.body && JSON.stringify([d.kind, d.body]), true);
    const changes: TestChange[] = [];
    const modified = (d: Definition, old?: Definition) => {
        if (d.mode === 'normal' || d.mode === old?.mode) return;
        changes.push({ change: d.mode === 'skip' ? 'skipped' : 'focused', kind: d.kind, after: location(d), ...(old ? { before: location(old) } : {}) });
    };
    for (const old of before) {
        const candidate = paired.get(old);
        if (candidate) modified(candidate, old);
        else if (!incomplete.has(old.file) && old.kind === 'test' && old.runnable) changes.push({ change: 'removed', kind: old.kind, before: location(old) });
    }
    for (const d of available) modified(d);
    return changes;
}

/** Diff headers abbreviate a Git object ID. Verify every hunk arrived before claiming a comparison. */
function matchesBlob(text: string, oid: string): boolean {
    const header = 'blob ' + Buffer.byteLength(text) + '\0';
    return ['sha1', 'sha256'].some(algorithm => createHash(algorithm).update(header).update(text).digest('hex').startsWith(oid));
}

export function compareTestDefinitions(cwd: string, diff: string, files?: string[], ignore?: string[], resolvedBase?: () => string | undefined): TestComparison | undefined {
    const before: Definition[] = [], after: Definition[] = [];
    const incomplete = new Set<string>();
    const reasons = new Map<string, string>();
    const comparedFiles = new Set<string>();
    const patches: Array<{ oldFile: string; newFile: string; eligible: string[]; file: string; section: string; oldRef: string; newOid?: string }> = [];
    let baseRef: string | undefined;
    for (const section of diff.split(/^diff --git /m)) {
        const meta = section.split(/^@@ /m, 1)[0];
        const oldFile = diffPath(/^--- (.+)$/m.exec(meta)?.[1] ?? '', 'a/') || diffPath(/^rename from (.+)$/m.exec(meta)?.[1] ?? '', '');
        const newFile = diffPath(/^\+\+\+ (.+)$/m.exec(meta)?.[1] ?? '', 'b/') || diffPath(/^rename to (.+)$/m.exec(meta)?.[1] ?? '', '');
        if (!supported(oldFile) && !supported(newFile)) continue;
        const eligible = FileScanner.filterPaths([oldFile, newFile].filter(file => supported(file) && !isGeneratedSource(file, '')), { patterns: files ?? ['**/*'], ignore });
        if (!eligible.length) continue;
        const file = eligible.includes(newFile) ? newFile : oldFile;
        // A pure rename between test paths preserves every definition.
        if (!section.includes('\n@@ ') && eligible.includes(oldFile) && eligible.includes(newFile) && /^similarity index 100%$/m.test(meta)) {
            comparedFiles.add(file);
            continue;
        }
        const index = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/m.exec(meta);
        if (index) {
            patches.push({ oldFile, newFile, eligible, file, section, oldRef: index[1], newOid: index[2] });
        } else if (oldFile && newFile && /^similarity index 100%$/m.test(meta) && (baseRef ??= resolvedBase?.())) {
            patches.push({ oldFile, newFile, eligible, file, section, oldRef: baseRef + ':' + oldFile });
        } else reasons.set(file, 'base blob not identified');
    }
    const ids = new Set(patches.filter(p => p.oldFile).map(p => p.oldRef));
    const blobs = readGitBlobs(cwd, [...ids]);
    for (const { oldFile, newFile, eligible, file, section, oldRef, newOid } of patches) {
        const base = oldFile ? blobs.get(oldRef) : '';
        if (base === undefined) { reasons.set(file, 'base blob unavailable'); continue; }
        const candidate = newOid ? candidateText(base, section) : base;
        if (candidate === undefined || (newOid && (newFile ? !matchesBlob(candidate, newOid) : candidate !== ''))) { reasons.set(file, 'patch does not match its base'); continue; }
        for (const [file, source, list] of [[oldFile, base, before], [newFile, candidate, after]] as const) {
            if (!eligible.includes(file) || isGeneratedSource(file, source)) continue;
            comparedFiles.add(file);
            const parsed = testDefinitions(file, source);
            for (const definition of parsed.definitions) list.push(definition);
            if (parsed.partial) {
                incomplete.add(file);
                reasons.set(file, 'unsupported declaration or syntax');
            }
        }
    }
    if (!comparedFiles.size && !reasons.size) return undefined;
    return { changes: changesBetween(before, after, incomplete), incomplete: [...reasons].map(([file, why]) => file + ' (' + why + ')').sort(), files: [...comparedFiles] };
}

export function testChangeText(change: TestChange): string {
    const where = (d: TestLocation) => d.file + ':' + d.line + ' ' + d.declaration;
    return [(change.change === 'removed' ? 'base test no longer matched' : change.kind + ' ' + change.change), ...(change.before ? ['base ' + where(change.before)] : []),
        ...(change.after ? ['candidate ' + where(change.after)] : [])].join(' · ');
}
