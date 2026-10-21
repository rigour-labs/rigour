/**
 * Review state that survives a throwaway clone: the agent review acks (`rigour_review_ack`, `rigour review-ack`: the
 * ledger in .rigour/review-ledger.jsonl) and the reviewer's last verdict on the branch (the store in the git
 * directory, reviewer/store.ts). A cloud agent discards both with its clone, so every push reviewed everything again.
 *
 * `exportReviewState` writes one file, keyed by branch, head commit and tree (the content); a later run on the same
 * pull request imports it (`rigour review-export --bundle`, `rigour review-import`), carried by the team's own
 * actions/cache or upload-artifact. Nothing is sent anywhere else.
 *
 * What import takes, and why it is safe:
 * - acks are keyed by each function's content hash: any one whose code changed since never matches, so all are merged;
 * - the verdict only on the same branch, at the same commit or one it is an ancestor of (what a delta review builds
 *   on), and never over a newer verdict this clone already has. Anything else is skipped, and the result says why.
 * An enforcing check (`--independent`) ignores acks, imported or not, and the reviewer never runs in CI.
 */
import fs from 'fs';
import path from 'path';
import { readLedger, recordReview, type LedgerEntry } from './ledger.js';
import { defaultExec, GH_TIMEOUT_MS, type Exec } from './reviewer/exec.js';
import { VerdictStore, type BranchState, type ContentEntry } from './reviewer/store.js';

export const REVIEW_STATE_KIND = 'rigour-review-state';

export interface ReviewStateBundle {
    kind: typeof REVIEW_STATE_KIND;
    version: 1;
    branch: string;
    head: string;
    /** The tree of `head`: the content the state was saved for. */
    tree: string;
    created_at: string;
    ledger: LedgerEntry[];
    /** The branch's last verdict and the files beside it, by file name; content entries that point at it. */
    reviewer?: { state: BranchState; files: Record<string, unknown>; content: Record<string, ContentEntry> };
}

export interface ReviewStateImport {
    acks: { added: number; known: number };
    verdict: 'imported' | 'skipped' | 'none';
    /** Why the verdict was skipped. */
    reason?: string;
}

/** A verdict's own files: `<head>.<fingerprint>.json` and its `.open`, `.record` and `.decided` siblings. */
const VERDICT_FILE = /^[0-9a-f]{7,64}\.[0-9a-f]{8}(?:\.(?:open|record|decided))?\.json$/;
const CONTENT_KEY = /^[0-9a-f]{8,128}$/;
const SIBLINGS = ['', '.open', '.record', '.decided'];

type Git = (args: string[]) => Promise<{ code: number; out: string }>;

function gitIn(cwd: string, exec: Exec): Git {
    return async args => {
        const r = await exec('git', args, { cwd, timeoutMs: GH_TIMEOUT_MS });
        return { code: r.exitCode, out: r.stdout.trim() };
    };
}

export async function exportReviewState(cwd: string, exec: Exec = defaultExec): Promise<ReviewStateBundle> {
    const git = gitIn(cwd, exec);
    const [branch, head, tree] = await Promise.all([git(['rev-parse', '--abbrev-ref', 'HEAD']), git(['rev-parse', 'HEAD']), git(['rev-parse', 'HEAD^{tree}'])]);
    if (head.code !== 0 || !head.out) throw new Error('not a git repository with a commit: nothing to key the review state by');
    const store = await VerdictStore.open(cwd, exec);
    const reviewer = store && branch.out !== 'HEAD' ? reviewerState(store, branch.out) : undefined;
    return { kind: REVIEW_STATE_KIND, version: 1, branch: branch.out, head: head.out, tree: tree.out, created_at: new Date().toISOString(), ledger: readLedger(cwd), ...(reviewer ? { reviewer } : {}) };
}

function reviewerState(store: VerdictStore, branch: string): ReviewStateBundle['reviewer'] | undefined {
    const state = store.branchState(branch);
    if (!state || !fs.existsSync(state.verdict)) return undefined;
    const name = path.basename(state.verdict);
    const files: Record<string, unknown> = {};
    for (const suffix of SIBLINGS) {
        const file = name.replace(/\.json$/, `${suffix}.json`);
        const value = store.readJson(path.join(path.dirname(state.verdict), file));
        if (value !== undefined) files[file] = value;
    }
    const content: Record<string, ContentEntry> = {};
    const dir = path.join(store.root, 'content');
    for (const file of safeList(dir)) {
        const entry = store.readJson<ContentEntry>(path.join(dir, file));
        if (entry && path.basename(entry.verdict) === name) content[file.replace(/\.json$/, '')] = { ...entry, verdict: name };
    }
    return { state: { ...state, verdict: name }, files, content };
}

function safeList(dir: string): string[] {
    try { return fs.readdirSync(dir).filter(f => f.endsWith('.json')); } catch { return []; }
}

/** The bundle as read from a file: refused unless it is one, of a version this Rigour reads. */
export function parseReviewState(text: string): ReviewStateBundle {
    let value: any;
    try { value = JSON.parse(text); } catch (error) { throw new Error(`not JSON: ${error instanceof Error ? error.message : String(error)}`); }
    if (value?.kind !== REVIEW_STATE_KIND) throw new Error(`not a Rigour review state file (kind is not ${REVIEW_STATE_KIND})`);
    if (value.version !== 1) throw new Error(`review state version ${String(value.version)}; this Rigour reads version 1`);
    if (typeof value.branch !== 'string' || typeof value.head !== 'string' || !Array.isArray(value.ledger)) throw new Error('review state without its branch, head or acks');
    return value as ReviewStateBundle;
}

export async function importReviewState(cwd: string, bundle: ReviewStateBundle, exec: Exec = defaultExec): Promise<ReviewStateImport> {
    const acks = importAcks(cwd, bundle.ledger);
    if (!bundle.reviewer) return { acks, verdict: 'none' };
    const why = await whyNotVerdict(cwd, bundle, exec);
    if (why) return { acks, verdict: 'skipped', reason: why };
    const store = await VerdictStore.open(cwd, exec);
    if (!store) return { acks, verdict: 'skipped', reason: 'not a git repository' };
    const local = store.branchState(bundle.branch);
    if (local && Date.parse(local.at) >= Date.parse(bundle.reviewer.state.at)) return { acks, verdict: 'skipped', reason: 'this clone already has a verdict as new or newer' };
    writeVerdict(store, bundle.branch, bundle.reviewer);
    return { acks, verdict: 'imported' };
}

/** Every ack this clone does not have, as recorded (its time kept); entries that are not acks are left out. */
function importAcks(cwd: string, entries: unknown[]): ReviewStateImport['acks'] {
    const key = (e: LedgerEntry) => [e.file, e.function, e.hash, e.verdict, e.at].join('\u0000');
    const have = new Set(readLedger(cwd).map(key));
    let added = 0;
    let known = 0;
    for (const e of entries.filter(isAck)) {
        if (have.has(key(e))) { known++; continue; }
        recordReview(cwd, { file: e.file, function: e.function, hash: e.hash, reviewer: e.reviewer, verdict: e.verdict, note: e.note }, e.at);
        have.add(key(e));
        added++;
    }
    return { added, known };
}

function isAck(e: any): e is LedgerEntry {
    return !!e && ['file', 'function', 'hash', 'reviewer', 'note', 'at'].every(k => typeof e[k] === 'string') && (e.verdict === 'fixed' || e.verdict === 'no_issue');
}

/** Why this clone cannot take the bundle's verdict, or undefined when it can. */
async function whyNotVerdict(cwd: string, bundle: ReviewStateBundle, exec: Exec): Promise<string | undefined> {
    const git = gitIn(cwd, exec);
    const branch = (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).out;
    if (branch !== bundle.branch) return `saved on ${bundle.branch}, this clone is on ${branch || 'no branch'}`;
    const head = (await git(['rev-parse', 'HEAD'])).out;
    if (head === bundle.head) return badFiles(bundle.reviewer!);
    const ancestor = await git(['merge-base', '--is-ancestor', bundle.head, 'HEAD']);
    if (ancestor.code !== 0) return `saved at ${bundle.head.slice(0, 9)}, which is not in this branch's history here (a rebase, or a shallow clone)`;
    return badFiles(bundle.reviewer!);
}

function badFiles(reviewer: NonNullable<ReviewStateBundle['reviewer']>): string | undefined {
    const names = [reviewer.state.verdict, ...Object.keys(reviewer.files)];
    if (names.some(n => !VERDICT_FILE.test(n)) || !(reviewer.state.verdict in reviewer.files)) return 'its verdict files are not named as the reviewer names them';
    if (Object.keys(reviewer.content).some(k => !CONTENT_KEY.test(k))) return 'its content keys are not the reviewer\'s';
    return undefined;
}

function writeVerdict(store: VerdictStore, branch: string, reviewer: NonNullable<ReviewStateBundle['reviewer']>): void {
    for (const [name, value] of Object.entries(reviewer.files)) store.writeJson(path.join(store.root, name), value);
    const verdict = path.join(store.root, reviewer.state.verdict);
    store.writeJson(store.branchFile(branch), { ...reviewer.state, verdict });
    for (const [key, entry] of Object.entries(reviewer.content)) {
        if (!store.contentEntry(key)) store.recordContent(key, { ...entry, verdict });
    }
}
