/**
 * Writes a change feeds without touching them: a change to a builder or a caller, where the write itself is in a
 * file the change left alone. The writes in the files near the changed ones in the import graph (the files that
 * import them, two imports away, and what those import) are judged, and each one whose rows the flow read from a
 * changed file is reported there: at the line that made the key optional when there is one, naming where the write is.
 */
import path from 'path';
import { judgeWrite, type Database, type Issue } from './findings.js';
import { fileText } from './file-cache.js';
import { CANDIDATE, SKIPPED } from './files.js';
import type { WriteFinding, WriteJudgement } from './index.js';
import type { Sources } from './sources.js';
import type { UnjudgedWrite } from './unjudged.js';
import { findWrites, type Write } from './writes.js';

/** Files with writes judged for one run's change: past it, writes further away are not looked at. */
const MAX_FILES = 20;

export function downstreamJudgement(changed: string[], sources: Sources, databases: Database[]): WriteJudgement {
    const judgement: WriteJudgement = { findings: [], unjudged: [] };
    const changedFiles = changed.map(file => sources.absolute(file));
    for (const file of nearby(changedFiles, sources)) {
        const relative = path.relative(sources.absolute('.'), file).split(path.sep).join('/');
        for (const write of findWrites(relative, fileText(file)!, sources)) {
            const fed = changedFiles.find(changedFile => write.feeds?.has(changedFile));
            if (fed) attribute(judgement, write, judgeWrite(write, databases), { file: fed, relative: path.relative(sources.absolute('.'), fed).split(path.sep).join('/'), at: relative });
        }
    }
    return judgement;
}

/** Files with writes near the changed ones: their importers (two imports away), and what those import. */
function nearby(changed: string[], sources: Sources): string[] {
    const importers = [...changed, ...sources.dependents(changed, 2)];
    const near = new Set([...importers, ...importers.flatMap(file => sources.importsOf(file))]);
    return [...near].filter(file => !changed.includes(file) && !SKIPPED.test(file.split(path.sep).join('/')) && CANDIDATE.test(fileText(file) ?? ''))
        .slice(0, MAX_FILES);
}

interface Fed { file: string; relative: string; at: string }

function attribute(judgement: WriteJudgement, write: Write, judged: ReturnType<typeof judgeWrite>, fed: Fed): void {
    const lines = write.feeds!.get(fed.file)!;
    const where = ` (the ${write.verb} is at \`${fed.at}:${write.line}\`)`;
    judgement.findings.push(...judged.issues.map((issue): WriteFinding => ({
        file: fed.relative, line: originLine(write, issue, fed.file) ?? lines[0], lines, message: issue.message + where, hint: issue.hint,
    })));
    if (judged.unjudged) judgement.unjudged.push({ file: fed.relative, line: lines[0], lines, reason: judged.unjudged } satisfies UnjudgedWrite);
}

/** Where the changed file made the finding's column optional. */
function originLine(write: Write, issue: Issue, file: string): number | undefined {
    return issue.column ? write.origins?.get(issue.column)?.find(origin => origin.file === file)?.line : undefined;
}
