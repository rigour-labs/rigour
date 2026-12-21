import { createHash } from 'node:crypto';
import { FileScanner } from '../utils/scanner.js';
import { isGeneratedSource } from './generated-files.js';
import { readGitBlobs } from '../gates/logic-drift-git-base.js';
import { candidateText, diffPath } from './verification-diff.js';
import { isTestFile } from './test-files.js';
import { testDefinitions, type Definition, type TestLocation } from './test-definitions.js';
import fs from 'node:fs';
import path from 'node:path';
import { unread } from '../gates/write-contract/confined.js';
import { addedSkips } from './added-skips.js';

export interface TestChange {
    /** `possibly-moved`: a base test with no match in a candidate file that could not be fully read, so it may live on under a declaration the comparison cannot name. */
    change: 'skipped' | 'focused' | 'removed' | 'possibly-moved';
    /** `setting`: a line of CI or test-runner config that turns tests off (added-skips.ts). */
    kind: 'suite' | 'test' | 'setting';
    /**
     * A skip that is a note (low): one that applies only on some platforms, versions or installs, or one the change moved.
     * `retitled`: a `possibly-moved` test whose place now holds one new definition with another title and a body that changed too much to say.
     */
    note?: 'conditional' | 'moved' | 'retitled';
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

/** Which base files cannot support a claim that one of their tests is gone, and how far the claim can go. */
interface PartialFiles { base: ReadonlySet<string>; candidate: ReadonlySet<string> }

function unmatched(old: Definition, partial: PartialFiles): TestChange | undefined {
    if (partial.base.has(old.file) || old.kind !== 'test' || !old.runnable) return undefined;
    return { change: partial.candidate.has(old.file) ? 'possibly-moved' : 'removed', kind: old.kind, before: location(old) };
}

/** Compare the full definitions on both sides. Consume each match once, including across files. */
function changesBetween(before: Definition[], after: Definition[], partial: PartialFiles): TestChange[] {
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
    const renamed = pairRenamed(before, after, paired, available);
    const changes: TestChange[] = [];
    const modified = (d: Definition, old?: Definition) => {
        if (d.mode === 'normal' || d.mode === old?.mode) return;
        // A skip only on some platforms, runtime versions or environments is a note, as a Python one is (added-skips.ts).
        const note = d.mode === 'skip' && d.conditional ? { note: 'conditional' as const } : {};
        changes.push({ change: d.mode === 'skip' ? 'skipped' : 'focused', kind: d.kind, after: location(d), ...(old ? { before: location(old) } : {}), ...note });
    };
    for (const old of before) {
        const candidate = paired.get(old);
        const gone = candidate ? undefined : unmatched(old, partial);
        if (candidate) modified(candidate, old);
        if (gone) changes.push(gone);
        // Retitled in place with a body that shares little with the old one: maybe the same test, maybe a replacement.
        if (candidate && renamed.has(old) && old.kind === 'test' && old.runnable) changes.push({ change: 'possibly-moved', kind: old.kind, note: 'retitled', before: location(old), after: location(candidate) });
    }
    // A new test that is skipped or focused by itself (`.skip`, `.only`) is reported; one that runs only where its
    // condition holds (`runIf(isBuild)`, `skipIf(isWindows)`) took nothing away: it never ran before this change.
    for (const d of available) if (d.modeFrom !== 'condition') modified(d);
    return changes;
}

/** Words, numbers and strings of a body, for telling how much of a test a retitled one kept. */
function tokens(body: string | undefined): Set<string> {
    return new Set((body ?? '').match(/[A-Za-z_$][\w$]*|\d+(?:\.\d+)?|'[^'\n]*'|"[^"\n]*"|`[^`]*`/g) ?? []);
}

function similarity(a: Definition, b: Definition): number {
    const x = tokens(a.body), y = tokens(b.body);
    if (!x.size || !y.size) return 0;
    let shared = 0;
    for (const t of x) if (y.has(t)) shared++;
    return shared / (x.size + y.size - shared);
}

/** How much of its body a retitled test must keep to count as the same test. */
const SAME_TEST = 0.5;

/**
 * Pair definitions retitled in place: in one file and group, an old definition and a new one left over by every other
 * match, when the new body keeps most of the old one, or when they are the only ones left there and sit in the same
 * place among their neighbours. The pairs of the second kind come back, for a note: the body changed too much to say.
 */
function pairRenamed(before: Definition[], after: Definition[], paired: Map<Definition, Definition>, available: Set<Definition>): Set<Definition> {
    const weak = new Set<Definition>();
    const key = (d: Definition) => JSON.stringify([d.file, d.kind, d.group]);
    const olds = new Map<string, Definition[]>(), news = new Map<string, Definition[]>();
    const add = (map: Map<string, Definition[]>, d: Definition) => {
        const list = map.get(key(d));
        if (list) list.push(d);
        else map.set(key(d), [d]);
    };
    for (const d of before) if (!paired.has(d)) add(olds, d);
    for (const d of available) add(news, d);
    const pair = (old: Definition, candidate: Definition) => { paired.set(old, candidate); available.delete(candidate); };
    for (const [k, left] of olds) {
        const right = news.get(k);
        if (!right?.length) continue;
        const scored = left.flatMap(old => right.map(candidate => ({ old, candidate, score: similarity(old, candidate) })))
            .filter(p => p.score >= SAME_TEST).sort((a, b) => b.score - a.score);
        for (const { old, candidate } of scored) if (!paired.has(old) && available.has(candidate)) pair(old, candidate);
        const oldLeft = left.filter(d => !paired.has(d)), newLeft = right.filter(d => available.has(d));
        if (oldLeft.length === 1 && newLeft.length === 1 && samePlace(oldLeft[0], newLeft[0], before, after, paired)) {
            pair(oldLeft[0], newLeft[0]);
            weak.add(oldLeft[0]);
        }
    }
    return weak;
}

/** Whether a new definition sits where the old one did: after the same neighbour, or before it, in the same file and group. */
function samePlace(old: Definition, candidate: Definition, before: Definition[], after: Definition[], paired: Map<Definition, Definition>): boolean {
    const siblings = (list: Definition[], d: Definition) => list.filter(o => o.file === d.file && o.group === d.group);
    const olds = siblings(before, old), news = siblings(after, candidate);
    const i = olds.indexOf(old), j = news.indexOf(candidate);
    const neighbour = (offset: number) => {
        const o = olds[i + offset], n = news[j + offset];
        return o === undefined ? n === undefined : n !== undefined && paired.get(o) === n;
    };
    return neighbour(-1) || neighbour(1);
}

/** Diff headers abbreviate a Git object ID. Verify every hunk arrived before claiming a comparison. */
function matchesBlob(text: string, oid: string): boolean {
    const header = 'blob ' + Buffer.byteLength(text) + '\0';
    return ['sha1', 'sha256'].some(algorithm => createHash(algorithm).update(header).update(text).digest('hex').startsWith(oid));
}

export function compareTestDefinitions(cwd: string, diff: string, files?: string[], ignore?: string[], resolvedBase?: () => string | undefined): TestComparison | undefined {
    const before: Definition[] = [], after: Definition[] = [];
    const partial = { base: new Set<string>(), candidate: new Set<string>() };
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
        // Both sides are keyed by the base path, so a rename and an in-place edit are judged alike.
        for (const [file, source, list, side] of [[oldFile, base, before, partial.base], [newFile, candidate, after, partial.candidate]] as const) {
            if (!eligible.includes(file) || isGeneratedSource(file, source)) continue;
            comparedFiles.add(file);
            const parsed = testDefinitions(file, source);
            for (const definition of parsed.definitions) list.push(definition);
            if (parsed.partial) {
                side.add(oldFile);
                reasons.set(file, 'unsupported declaration or syntax');
            }
        }
    }
    // Skips the definitions cannot show: in Python tests, and in CI or test-runner config.
    // A whole-repository review covers dot folders too (`.github/workflows`), which `**/*` alone does not match.
    const skips = addedSkips(diff, paths => FileScanner.filterPaths(paths, { patterns: files ?? ['**/*', '**/.*', '**/.*/**'], ignore }), file => readInside(cwd, file));
    if (!comparedFiles.size && !reasons.size && !skips.length) return undefined;
    return { changes: [...changesBetween(before, after, partial), ...skips], incomplete: [...reasons].map(([file, why]) => file + ' (' + why + ')').sort(), files: [...comparedFiles] };
}

function headline(change: TestChange): string {
    if (change.change === 'removed') return 'base test no longer matched';
    if (change.change === 'possibly-moved') return 'base test possibly moved or renamed';
    return change.kind + ' ' + change.change;
}

/**
 * A test the change removed or turned off (skipped, or others left out by a focused one) is a point to fix, shown by
 * default and never blocking (medium); one that may only have moved is a note (low).
 */
export function testChangeSeverity(change: TestChange): 'medium' | 'low' {
    return change.change === 'possibly-moved' || change.note ? 'low' : 'medium';
}

/** The title a review finding uses for a test change. */
export function testChangeTitle(change: TestChange): string {
    const text = headline(change);
    return change.change === 'removed' || change.change === 'possibly-moved' ? text[0].toUpperCase() + text.slice(1) : text;
}

export function testChangeText(change: TestChange): string {
    const where = (d: TestLocation) => d.file + ':' + d.line + ' ' + d.declaration;
    const note = change.note === 'retitled' ? ' (a test with another title and a different body took its place)'
        : change.change === 'possibly-moved' ? ' (its file is only partly read)'
        : change.note === 'conditional' ? ' (only on some platforms, versions or installs)'
        : change.note === 'moved' ? ' (moved: the same skip was removed elsewhere in the change)' : '';
    return [headline(change) + note, ...(change.before ? ['base ' + where(change.before)] : []),
        ...(change.after ? ['candidate ' + where(change.after)] : [])].join(' · ');
}

/** A file of the checkout as the change leaves it, for the context of an added line; never one that leads outside the repository. */
function readInside(cwd: string, file: string): string | undefined {
    if (unread(cwd, file, true)) return undefined;
    try {
        return fs.readFileSync(path.join(cwd, file), 'utf8');
    } catch {
        return undefined;
    }
}
