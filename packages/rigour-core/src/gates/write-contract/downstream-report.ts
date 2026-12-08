/**
 * How a write fed from a changed file is reported there: one finding per changed line and message, naming every write
 * it reaches (the first few, then how many more), so findings folded together never hide a write.
 */
import type { Issue, Judgement } from './findings.js';
import type { WriteJudgement } from './index.js';
import { boundNote } from './unjudged.js';
import type { Write } from './writes.js';

/** Writes named in full in one finding; the rest are counted. */
const SHOWN = 3;

export interface Fed { file: string; relative: string; at: string }

export function attributeFed(judgement: WriteJudgement, write: Write, judged: Judgement, fed: Fed): void {
    const lines = write.feeds!.get(fed.file)!;
    for (const issue of judged.issues) {
        const line = originLine(write, issue, fed.file) ?? lines[0];
        const at = `${write.verb} at \`${fed.at}:${write.line}\``;
        const same = judgement.findings.find(f => f.file === fed.relative && f.line === line && f.base === issue.message);
        if (same) same.writes!.push(at);
        else judgement.findings.push({ file: fed.relative, line, lines, message: issue.message, hint: issue.hint, base: issue.message, writes: [at] });
    }
    for (const finding of judgement.findings) if (finding.writes) finding.message = `${finding.base} (${listed(finding.writes)})`;
    if (judged.unjudged) judgement.unjudged.push({ file: fed.relative, line: lines[0], lines, reason: judged.unjudged, ...boundNote(judged.unjudged, write.note) });
}

/** `the upsert at a.ts:3`, or the first few and `+N more`. */
function listed(writes: string[]): string {
    const shown = writes.slice(0, SHOWN).map(at => `the ${at}`).join(', ');
    return writes.length > SHOWN ? `${shown} +${writes.length - SHOWN} more` : shown;
}

/** Where the changed file made the finding's column optional. */
function originLine(write: Write, issue: Issue, file: string): number | undefined {
    return issue.column ? write.origins?.get(issue.column)?.find(origin => origin.file === file)?.line : undefined;
}
