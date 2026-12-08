/**
 * The write contract at the edit. Beyond the edited file, an edit to a builder or a caller is followed to the writes
 * it feeds (as the review does), and a write's rows to the callers that pass them. The hook has no index of the
 * repository; importers are found from git, within one time budget for the whole edit (the file as committed
 * included). Past it, or past a bound, the edit gets a write not judged (limit), never a silent pass.
 *
 * The write contract never costs the hook its other gates: an error in it is said in one line, and the rest still runs.
 */
import { downstreamJudgement } from '../gates/write-contract/downstream.js';
import { SKIPPED, SOURCE } from '../gates/write-contract/files.js';
import { writeContractFindings, type Databases, type WriteJudgement } from '../gates/write-contract/index.js';
import { Sources } from '../gates/write-contract/sources.js';
import { unjudgedSummary } from '../gates/write-contract/unjudged.js';

/** How long the write contract may follow rows beyond the edited file, per edit. */
const BUDGET_MS = 300;

/** The sources one edit is judged with, after and as committed: importers from git, until the budget is spent. */
export function editSources(cwd: string, relPath: string, budgetMs = BUDGET_MS): Sources {
    return new Sources(cwd, { changed: [relPath], grep: true, budgetMs });
}

/** The edited file's own writes, judged; an error in the check is a judgement that says so. */
export async function editFindings(relPath: string, content: string, databases: Databases, sources: Sources): Promise<WriteJudgement> {
    return guarded(() => writeContractFindings(relPath, content, databases, sources));
}

/** The writes elsewhere that the edited file feeds, judged; nothing when there are no migrations. */
export async function editDownstream(relPath: string, content: string, sources: Sources, databases: Databases): Promise<WriteJudgement> {
    return guarded(async () => {
        const loaded = SOURCE.test(relPath) && !SKIPPED.test(relPath.replace(/\\/g, '/')) ? await databases() : [];
        if (loaded.length === 0) return { findings: [], unjudged: [] };
        sources.home(relPath, content);
        return downstreamJudgement([relPath], sources, loaded);
    });
}

async function guarded(judge: () => Promise<WriteJudgement>): Promise<WriteJudgement> {
    try {
        return await judge();
    } catch (error) {
        return { findings: [], unjudged: [], failed: error instanceof Error ? error.message : String(error) };
    }
}

/**
 * What the write contract could not judge among the writes on lines this edit changed (every line, for a new file),
 * that it does not apply when there are no migrations, or that it failed: one line, never a finding.
 */
export function writeInfo(judged: WriteJudgement[], changed: Set<number> | undefined): string[] {
    const failed = judged.find(result => result.failed)?.failed;
    if (failed !== undefined) return [`write contract: not judged: the check failed (${failed})`];
    const unjudged = unjudgedInfo(judged, changed);
    const remarks = judged.flatMap(result => result.remarks ?? []).filter(remark => !changed || remark.lines.some(line => changed.has(line)))
        .map(remark => `write contract: ${remark.text}`).filter(line => !unjudged.some(said => said.endsWith(line.slice('write contract: '.length))));
    return [...unjudged, ...new Set(remarks)];
}

function unjudgedInfo(judged: WriteJudgement[], changed: Set<number> | undefined): string[] {
    const inEdit = judged.flatMap(result => result.unjudged.map(write => ({ write, inapplicable: result.inapplicable })))
        .filter(({ write }) => !changed || write.lines.some(line => changed.has(line)));
    if (inEdit.length === 0) return [];
    const inapplicable = inEdit.find(entry => entry.inapplicable)?.inapplicable;
    if (inapplicable) return [`write contract: ${inapplicable}`];
    // A bound said for the edited file once: its own write and the writes beyond it stop at the same place.
    const said = new Map(inEdit.map(({ write }) => [write.note ? `${write.file.replace(/\\/g, '/')}\u0000${sameStop(write.note)}` : write, write]));
    return [`write contract: ${unjudgedSummary([...said.values()])}`];
}

/** Importers not searched, for the edited file's own write or for writes beyond it, is one stop: keyed by why. */
function sameStop(note: string): string {
    const why = /^importers not searched: (.*)$/.exec(note)?.[1] ?? /^rows from this file may reach writes in importers that were not searched \((.*)\)$/.exec(note)?.[1];
    return why === undefined ? note : `not searched: ${why.split(';')[0]}`;
}
