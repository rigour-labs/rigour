/**
 * The write contract at the edit, beyond the edited file: an edit to a builder or a caller is followed to the writes
 * it feeds (as the review does), and a write's rows to the callers that pass them. The hook has no index of the
 * repository; importers are found with `git grep`, within a time budget. Past it, or past a bound, the edit gets a
 * write not judged (limit), never a silent pass.
 */
import { downstreamJudgement } from '../gates/write-contract/downstream.js';
import { SKIPPED, SOURCE } from '../gates/write-contract/files.js';
import type { Database } from '../gates/write-contract/findings.js';
import type { WriteJudgement } from '../gates/write-contract/index.js';
import { Sources } from '../gates/write-contract/sources.js';

/** How long the write contract may follow rows beyond the edited file, per edit. */
const BUDGET_MS = 300;

/** The sources one pass over an edited file reads with: importers by `git grep`, until the budget is spent. */
export function editSources(cwd: string, relPath: string): Sources {
    return new Sources(cwd, { changed: [relPath], grep: true, budgetMs: BUDGET_MS });
}

/** The writes elsewhere that the edited file feeds, judged; nothing when there are no migrations. */
export async function editDownstream(relPath: string, content: string, sources: Sources, databases: () => Promise<Database[]>): Promise<WriteJudgement> {
    const loaded = SOURCE.test(relPath) && !SKIPPED.test(relPath.replace(/\\/g, '/')) ? await databases() : [];
    if (loaded.length === 0) return { findings: [], unjudged: [] };
    sources.home(relPath, content);
    return downstreamJudgement([relPath], sources, loaded);
}
