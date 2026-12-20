/**
 * Which findings belong to a change.
 *
 * - findings: on a changed line; these decide PASS/FAIL. A finding that groups a file's violations becomes one
 *   finding per violation on a changed line (its `lines` and its `  L<n>:` detail lines). A deep finding on an
 *   unchanged line inside a changed function also belongs here, with
 *   `anchorLine` set to the nearest changed line (where a PR comment can go).
 * - fileFindings: about a changed file as a whole (no line); shown as context.
 * - contextFindings: deep findings elsewhere in a changed file; returned so
 *   nothing the model found disappears, never blocking.
 * - unlocated: no file at all; counted, never shown as a changed-line finding.
 * - outside: any other finding on an unchanged line; counted, and kept in
 *   outsideFindings so a check whose findings are all here can say so.
 *
 * The CLI, the MCP tool and the GitHub integration all use this, so the same
 * change gets the same verdict everywhere.
 */
import type { Failure } from '../types/index.js';
import type { RemovedBlock } from '../utils/diff.js';
import { anchorInChangedFunction, type LineSpan } from './changed-function-spans.js';

export interface ChangedLineSplit {
    findings: Failure[];
    fileFindings: Failure[];
    contextFindings: Failure[];
    unlocated: number;
    outside: number;
    outsideFindings: Failure[];
}

export function splitByChangedLines(
    failures: Failure[], changedLines: Record<string, Set<number>>, spans: Record<string, LineSpan[]> = {},
    removed: Record<string, RemovedBlock[]> = {},
): ChangedLineSplit {
    const split: ChangedLineSplit = { findings: [], fileFindings: [], contextFindings: [], unlocated: 0, outside: 0, outsideFindings: [] };
    for (const failure of failures) {
        const files = failure.files ?? [];
        if (files.length === 0) {
            split.unlocated++;
        } else if (failure.lines?.length && changedLineOf(failure, files, changedLines) !== undefined) {
            // A finding that groups a file's violations is in the change when any of them is.
            split.findings.push(...groupedInChange(failure, files, changedLines));
        } else if (failure.line === undefined) {
            if (files.some(file => changedLines[file])) split.fileFindings.push(failure);
            else leftOutside(split, failure);
        } else if (files.some(file => changedLines[file]?.has(failure.line as number) || removedInside(failure, removed[file]))) {
            split.findings.push(failure);
        } else if (failure.provenance === 'deep-analysis') {
            placeDeepFinding(failure, files, changedLines, spans, split);
        } else {
            leftOutside(split, failure);
        }
    }
    return split;
}

function leftOutside(split: ChangedLineSplit, failure: Failure): void {
    split.outside++;
    split.outsideFindings.push(failure);
}

function placeDeepFinding(
    failure: Failure, files: string[], changedLines: Record<string, Set<number>>, spans: Record<string, LineSpan[]>, split: ChangedLineSplit,
): void {
    for (const file of files) {
        const anchorLine = anchorInChangedFunction(failure.line as number, changedLines[file], spans[file]);
        if (anchorLine !== undefined) {
            split.findings.push({ ...failure, anchorLine });
            return;
        }
    }
    if (files.some(file => changedLines[file])) split.contextFindings.push(failure);
    else split.outside++;
}

/**
 * Whether the change deleted lines inside a multi-line finding (its line to endLine), such as an
 * option removed from a call whose first line did not change: that call is part of the change.
 */
function removedInside(failure: Failure, blocks: RemovedBlock[] | undefined): boolean {
    const end = failure.endLine;
    if (!blocks?.length || end === undefined || failure.line === undefined || end <= failure.line) return false;
    return blocks.some(block => block.line > (failure.line as number) && block.line <= end);
}

/** The first of a grouped finding's lines the change touched, in any of its files. */
function changedLineOf(failure: Failure, files: string[], changedLines: Record<string, Set<number>>): number | undefined {
    return [...failure.lines!].sort((a, b) => a - b).find(line => files.some(file => changedLines[file]?.has(line)));
}

const DETAIL_LINE = /^\s*L(\d+):/;

/**
 * A finding with `lines` in the change: each violation on a changed line a finding of its own, so each is dismissed on
 * its own. One whose lines are not violations (a long function's span) stays one finding, anchored on its first
 * changed line.
 */
function groupedInChange(failure: Failure, files: string[], changedLines: Record<string, Set<number>>): Failure[] {
    const violations = perViolation(failure, files, changedLines);
    if (violations) return violations;
    const at = changedLineOf(failure, files, changedLines)!;
    const own = narrowed(failure, files, changedLines);
    return [at === failure.line ? own : { ...own, anchorLine: at }];
}

/** A finding with `lines` that are not violations of their own (a function's span): its `lines` cut to the changed ones. */
function narrowed(failure: Failure, files: string[], changedLines: Record<string, Set<number>>): Failure {
    const changed = (line: number) => files.some(file => changedLines[file]?.has(line));
    const lines = failure.lines!.filter(changed);
    return lines.length === failure.lines!.length ? failure : { ...failure, lines };
}

/**
 * A grouped finding's violations on changed lines, one finding per line: the group's heading and that line's
 * `  L<n>:` details (with any lines that continue them), on that line. Each is keyed on its own violation, never on
 * the group, so a dismissal holds when another violation in the file comes or goes (review/finding-identity.ts adds
 * the code on its line). Each keeps the group's whole message as its legacy key material, the key a dismissal of the
 * group was recorded with. Undefined for a finding whose `L<n>:` details name fewer than two lines, or none changed.
 */
function perViolation(failure: Failure, files: string[], changedLines: Record<string, Set<number>>): Failure[] | undefined {
    const heading: string[] = [];
    const violations: Array<{ line: number; text: string[] }> = [];
    let last: { line: number; text: string[] } | undefined;
    for (const text of failure.details.split('\n')) {
        const at = DETAIL_LINE.exec(text);
        if (at) {
            // Two notes on one line (`new Buffer()` and the `Buffer()` constructor) are one finding.
            const line = Number(at[1]);
            last = violations.find(v => v.line === line) ?? violations[violations.push({ line, text: [] }) - 1];
            last.text.push(text);
        } else if (last) last.text.push(text);
        else heading.push(text);
    }
    // A finding about one line is already a finding of its own, keyed as its check keyed it.
    if (violations.length < 2) return undefined;
    const changed = violations.filter(v => files.some(file => changedLines[file]?.has(v.line)));
    if (changed.length === 0) return undefined;
    const { keyDetails: _group, anchorLine: _anchor, endLine: _end, ...rest } = failure;
    const legacyKeyDetails = failure.legacyKeyDetails ?? failure.details;
    return changed.map(v => ({ ...rest, details: [...heading, ...v.text].join('\n'), line: v.line, lines: [v.line], legacyKeyDetails }));
}
