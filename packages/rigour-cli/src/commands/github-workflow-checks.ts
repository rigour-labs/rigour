/**
 * Which of Rigour's three GitHub workflows a repository has (github-workflows.ts), for `rigour doctor` and Studio's
 * Setup page: the review on each pull request, learning on merge, and the nightly outcomes sweep. A file is
 * recognised by the marker `rigour setup --github` writes, or by what it runs, so a hand-written one counts too.
 * Only the review is a gap when absent; learning and the nightly sweep are optional and say so.
 */
import fs from 'fs';
import path from 'path';
import { WORKFLOW_MARKER, type WorkflowKind } from './github-workflows.js';

export interface WorkflowCheck {
    id: string;
    name: string;
    state: 'set up' | 'missing' | 'optional';
    detail: string;
    fix?: string;
}

const FIX = 'rigour setup --github';

/** The three `rigour doctor` reports on; the workflow a comment starts (--on-request) is a team's own choice. */
type CheckedKind = Exclude<WorkflowKind, 'request'>;

const RECOGNISE: Record<CheckedKind, (text: string) => boolean> = {
    review: text => /rigour-labs\/rigour@|review-post|\brigour review\b(?!-)|@rigour-labs\/cli(?:@\S+)?\s+review\b(?!-)/.test(text),
    learn: text => /\blearn-reviews\b/.test(text) && (/types:[^\n]*\bclosed\b/.test(text) || /^\s*push:/m.test(text)),
    outcomes: text => /^\s*schedule:/m.test(text) && /\brigour outcomes\b/.test(text),
};

const CHECKS: Array<{ kind: CheckedKind; id: string; name: string; missing: string; optional?: true }> = [
    { kind: 'review', id: 'pr', name: 'Reviews pull requests', missing: 'Not on this repository yet: one workflow file adds it' },
    { kind: 'learn', id: 'pr-learn', name: 'Learns when a pull request merges', missing: 'Not set up (optional): no workflow learns from merged pull requests', optional: true },
    { kind: 'outcomes', id: 'pr-outcomes', name: 'Sweeps outcomes nightly', missing: 'Not set up (optional): no scheduled workflow reads what happened after merges', optional: true },
];

/** The workflow files under .github/workflows, with their text. */
function workflowFiles(cwd: string): Array<{ file: string; text: string }> {
    const dir = path.join(cwd, '.github', 'workflows');
    let names: string[] = [];
    try { names = fs.readdirSync(dir).filter(f => /\.ya?ml$/.test(f)).sort(); } catch { return []; }
    return names.flatMap(file => {
        try { return [{ file, text: fs.readFileSync(path.join(dir, file), 'utf8') }]; } catch { return []; }
    });
}

/** The file that is this kind of workflow: one carrying its marker first, else one that runs what it runs. */
function find(files: Array<{ file: string; text: string }>, kind: CheckedKind): string | undefined {
    const first = (f: { text: string }) => f.text.split('\n', 1)[0].trim();
    const marked = files.find(f => first(f) === WORKFLOW_MARKER(kind));
    if (marked) return marked.file;
    // The one a comment starts names the review it starts, and is not it.
    return files.find(f => first(f) !== WORKFLOW_MARKER('request') && RECOGNISE[kind](f.text))?.file;
}

export function githubWorkflowChecks(cwd: string): WorkflowCheck[] {
    const files = workflowFiles(cwd);
    return CHECKS.map(({ kind, id, name, missing, optional }) => {
        const file = find(files, kind);
        return file
            ? { id, name, state: 'set up' as const, detail: `.github/workflows/${file}` }
            : { id, name, state: optional ? 'optional' as const : 'missing' as const, detail: missing, fix: FIX };
    });
}
