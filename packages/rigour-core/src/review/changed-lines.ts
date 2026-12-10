/**
 * Which findings belong to a change.
 *
 * - findings: on a changed line; these decide PASS/FAIL. A finding that groups a file's violations keeps only the
 *   ones on changed lines (its `lines` and its `  L<n>:` detail lines). A deep finding on an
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
            // A finding that groups a file's violations is in the change when any of them is: anchored on the first changed one.
            const at = changedLineOf(failure, files, changedLines)!;
            const own = narrowed(failure, files, changedLines);
            split.findings.push(at === failure.line ? own : { ...own, anchorLine: at });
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

/** A grouped finding cut to the violations on changed lines: its other `lines` and their `  L<n>:` details are left out. */
function narrowed(failure: Failure, files: string[], changedLines: Record<string, Set<number>>): Failure {
    const changed = (line: number) => files.some(file => changedLines[file]?.has(line));
    const lines = failure.lines!.filter(changed);
    if (lines.length === failure.lines!.length) return failure;
    const details = failure.details.split('\n').filter(text => {
        const at = DETAIL_LINE.exec(text);
        return !at || changed(Number(at[1]));
    }).join('\n');
    // Keyed on the details as the check wrote them: narrowed ones differ with each change, and a dismissal must hold.
    return details === failure.details ? { ...failure, lines } : { ...failure, lines, details, keyDetails: failure.keyDetails ?? failure.details };
}
