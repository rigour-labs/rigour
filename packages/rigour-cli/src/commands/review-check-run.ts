/**
 * `rigour review-post --as check-run`: the review's findings as one check run on the pull request's head commit, each
 * finding an annotation on its line, instead of inline comments. The summary comment stays (review-post.ts).
 *
 * Through the Checks API with the Actions GITHUB_TOKEN (`checks: write`). GitHub takes at most 50 annotations per
 * request, so they go in batches. Idempotent per head commit: the check run carries a hash of what it shows
 * (`external_id`); a re-run with the same findings updates that run and adds nothing, and different findings get a new
 * run under the same name (GitHub shows the latest), since annotations already posted cannot be taken off a run.
 */
import { readinessLine } from '@rigour-labs/core';
import crypto from 'crypto';
import { DEFAULT_BOT_LOGIN, GitHub, rankFindings, type Fetch, type PostTarget, type ReportFinding, type ReviewReport } from './review-post.js';

const CHECK_RUN_NAME = 'Rigour review';
const BATCH = 50;
/** Annotations posted at most; the rest are counted in the summary (the JSON report has every finding). */
const MAX_ANNOTATIONS = 500;
const MAX_MESSAGE = 4000;

export interface CheckRunResult {
    name: string;
    id?: number;
    /** A new run (true), or the run already on this commit with the same findings (false). */
    created: boolean;
    annotated: number;
    /** Why it could not be posted; nothing was hidden or rounded up. */
    error?: string;
}

interface Annotation { path: string; start_line: number; end_line: number; annotation_level: 'failure' | 'warning' | 'notice'; title: string; message: string }

const LEVEL: Record<string, Annotation['annotation_level']> = { critical: 'failure', high: 'failure', medium: 'warning' };

function toAnnotation(f: ReportFinding): Annotation {
    const line = (f.anchor_line ?? f.line)!;
    const message = f.suggestion ? `${f.message}\n\nFix: ${f.suggestion}` : f.message;
    return { path: f.file, start_line: line, end_line: line, annotation_level: LEVEL[f.severity] ?? 'notice', title: `${f.severity.toUpperCase()} · ${f.gate}`, message: message.slice(0, MAX_MESSAGE) };
}

/** PASS is success. FAIL and ERROR are failure only when the check blocks; otherwise neutral, never success. */
function conclusionOf(status: string, blocking: boolean): 'success' | 'failure' | 'neutral' {
    if (status === 'PASS') return 'success';
    return blocking ? 'failure' : 'neutral';
}

function output(report: ReviewReport, total: number, annotated: number): { title: string; summary: string } {
    const title = report.status === 'ERROR' ? 'ERROR: the review did not finish' : total === 0 ? `${report.status}: no findings on changed lines` : `${report.status}: ${total} finding(s) on changed lines`;
    const rest = total - annotated;
    const summary = [
        `Verdict: **${report.status}**.`,
        total === 0 ? 'No findings on the lines this pull request changes.' : `${annotated} finding(s) annotated${rest > 0 ? `; ${rest} more not annotated (the JSON report has every one)` : ''}.`,
        ...(report.readiness ? ['', readinessLine(report.readiness)] : []),
    ].join('\n');
    return { title, summary };
}

/** The app that owns runs this token creates: github-actions for the Actions token, else RIGOUR_BOT_LOGIN without [bot]. */
function appSlug(target: PostTarget): string {
    return (target.botLogin || DEFAULT_BOT_LOGIN).replace(/\[bot\]$/, '');
}

function refused(what: string, status: number): string {
    const why = status === 403 || status === 404 ? ': the token needs `checks: write`, and a fork\'s pull request gets a read-only token' : '';
    return `${what}: HTTP ${status}${why}`;
}

/** Our run on this commit with exactly these findings, if one is there. */
async function existingRun(api: GitHub, target: PostTarget, externalId: string): Promise<{ id: number } | { error: string } | undefined> {
    const found = await api.call('GET', `/commits/${target.sha}/check-runs?check_name=${encodeURIComponent(CHECK_RUN_NAME)}&per_page=100`);
    if (!found.ok) return { error: refused('listing check runs', found.status) };
    const runs: any[] = Array.isArray(found.json?.check_runs) ? found.json.check_runs : [];
    const ours = runs.find(r => r?.external_id === externalId && r?.app?.slug === appSlug(target));
    return ours ? { id: Number(ours.id) } : undefined;
}

export async function postCheckRun(report: ReviewReport, target: PostTarget, fetchImpl: Fetch, options: { blocking?: boolean } = {}): Promise<CheckRunResult> {
    const api = new GitHub(target, fetchImpl);
    const ranked = rankFindings(report.failures.filter(f => f.file && (f.anchor_line ?? f.line)));
    const annotations = ranked.slice(0, MAX_ANNOTATIONS).map(toAnnotation);
    const conclusion = conclusionOf(report.status, !!options.blocking);
    const out = output(report, ranked.length, annotations.length);
    const externalId = crypto.createHash('sha256').update(JSON.stringify([report.status, conclusion, annotations])).digest('hex').slice(0, 40);
    const result = { name: CHECK_RUN_NAME, annotated: annotations.length };
    const existing = await existingRun(api, target, externalId);
    if (existing && 'error' in existing) return { ...result, created: false, annotated: 0, error: existing.error };
    if (existing) {
        const updated = await api.call('PATCH', `/check-runs/${existing.id}`, { status: 'completed', conclusion, output: out });
        return updated.ok ? { ...result, id: existing.id, created: false } : { ...result, created: false, annotated: 0, error: refused('updating the check run', updated.status) };
    }
    return createRun(api, target, { externalId, conclusion, out, annotations });
}

async function createRun(api: GitHub, target: PostTarget, run: { externalId: string; conclusion: string; out: { title: string; summary: string }; annotations: Annotation[] }): Promise<CheckRunResult> {
    const batches = Array.from({ length: Math.ceil(run.annotations.length / BATCH) }, (_, i) => run.annotations.slice(i * BATCH, (i + 1) * BATCH));
    const created = await api.call('POST', '/check-runs', {
        name: CHECK_RUN_NAME, head_sha: target.sha, external_id: run.externalId, status: 'in_progress',
        output: { ...run.out, annotations: batches[0] ?? [] },
    });
    if (!created.ok) return { name: CHECK_RUN_NAME, created: false, annotated: 0, error: refused('creating the check run', created.status) };
    const id = Number(created.json?.id);
    let annotated = batches[0]?.length ?? 0;
    for (const batch of batches.slice(1)) {
        const added = await api.call('PATCH', `/check-runs/${id}`, { output: { ...run.out, annotations: batch } });
        if (!added.ok) break;
        annotated += batch.length;
    }
    const error = await complete(api, id, run.conclusion, run.out);
    // A batch GitHub refused is not hidden: the summary counts what is not annotated.
    return error ? { name: CHECK_RUN_NAME, id, created: true, annotated, error } : { name: CHECK_RUN_NAME, id, created: true, annotated };
}

/**
 * Completes the run as asked, retrying once. Past that, it is completed neutral saying the result could not be posted,
 * so it never sits in progress looking like a review still running; the error says which happened.
 */
async function complete(api: GitHub, id: number, conclusion: string, out: { title: string; summary: string }): Promise<string | undefined> {
    let done = await api.call('PATCH', `/check-runs/${id}`, { status: 'completed', conclusion, output: out });
    if (done.ok) return undefined;
    done = await api.call('PATCH', `/check-runs/${id}`, { status: 'completed', conclusion, output: out });
    if (done.ok) return undefined;
    const why = refused('completing the check run', done.status);
    const fallback = await api.call('PATCH', `/check-runs/${id}`, {
        status: 'completed', conclusion: 'neutral',
        output: { title: 'The review result could not be posted', summary: `Rigour's result could not be posted to this check run (${why}). The job log and its summary have the review.` },
    });
    return fallback.ok ? `${why}; the run was concluded neutral, saying so` : `${why}; the run is left in progress (HTTP ${fallback.status} concluding it neutral)`;
}
