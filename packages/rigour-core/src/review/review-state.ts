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
 *   one dated in the future is left out;
 * - the verdict only on the same branch, its commits named by full commit id (never a ref such as HEAD, which would
 *   name whatever this clone has) and each this branch's HEAD or an ancestor of it (what a delta review builds on),
 *   and never over a verdict this clone has on the same commit or a later one. It is stamped with the time it was
 *   imported here, never the file's own. Anything else is skipped, and the result says why.
 * A bundle is only as trustworthy as whoever can write the cache that carries it: an enforcing run (`--independent`)
 * ignores acks and stored verdicts, imported or not. So does CI, except that a reviewer running there to advise builds
 * on the pull request's last verdict (rigour setup --github --reviewer).
 */
import fs from 'fs';
import path from 'path';
import { readLedger, recordReview, type LedgerEntry } from './ledger.js';
import { defaultExec, GH_TIMEOUT_MS, type Exec } from './reviewer/exec.js';
import { VerdictStore, type BranchState, type ContentEntry } from './reviewer/store.js';

const REVIEW_STATE_KIND = 'rigour-review-state';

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
/** A full commit (or blob) id: SHA-1, or SHA-256 in a repository that uses it. */
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SHORT_TEXT = 200;
const MAX_CHAIN = 10_000;
/** How far a clock may run ahead of this one before a time from it is called the future. */
const CLOCK_SKEW_MS = 5 * 60_000;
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
    const forged = notCommitIds(value);
    if (forged) throw new Error(`review state whose ${forged}`);
    return value as ReviewStateBundle;
}

/** Which commit the bundle names by anything but a full commit id, or undefined when both are ids. */
function notCommitIds(bundle: { head?: unknown; reviewer?: { state?: { head?: unknown } } }): string | undefined {
    const name = (v: unknown) => JSON.stringify(String(v).slice(0, 80));
    if (!OBJECT_ID.test(String(bundle.head))) return `head ${name(bundle.head)} is not a full commit id`;
    if (bundle.reviewer && !OBJECT_ID.test(String(bundle.reviewer.state?.head))) return `verdict's commit ${name(bundle.reviewer.state?.head)} is not a full commit id`;
    return undefined;
}

export async function importReviewState(cwd: string, bundle: ReviewStateBundle, exec: Exec = defaultExec): Promise<ReviewStateImport> {
    const acks = importAcks(cwd, bundle.ledger);
    if (!bundle.reviewer) return { acks, verdict: 'none' };
    const why = await whyNotVerdict(cwd, bundle, exec);
    if (why) return { acks, verdict: 'skipped', reason: why };
    const store = await VerdictStore.open(cwd, exec);
    if (!store) return { acks, verdict: 'skipped', reason: 'not a git repository' };
    if (await hasNewer(gitIn(cwd, exec), store.branchState(bundle.branch), bundle.reviewer.state.head)) return { acks, verdict: 'skipped', reason: 'this clone already has a verdict as new or newer' };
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
    return !!e && ['file', 'function', 'hash', 'reviewer', 'note', 'at'].every(k => typeof e[k] === 'string') && (e.verdict === 'fixed' || e.verdict === 'no_issue') && notFuture(e.at);
}

/** A time that parses and is not ahead of this clock (past the skew allowed). */
function notFuture(at: unknown): boolean {
    const t = Date.parse(String(at));
    return Number.isFinite(t) && t <= Date.now() + CLOCK_SKEW_MS;
}

/** This clone's verdict on the branch is on `head` or a later commit, so the bundle's would be older or the same. */
async function hasNewer(git: Git, local: BranchState | undefined, head: string): Promise<boolean> {
    if (!local || !OBJECT_ID.test(String(local.head))) return false;
    return (await git(['merge-base', '--is-ancestor', head, local.head])).code === 0;
}

/** Why this clone cannot take the bundle's verdict, or undefined when it can. */
async function whyNotVerdict(cwd: string, bundle: ReviewStateBundle, exec: Exec): Promise<string | undefined> {
    const forged = notCommitIds(bundle);
    if (forged) return `its ${forged}`;
    const git = gitIn(cwd, exec);
    const branch = (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).out;
    if (branch !== bundle.branch) return `saved on ${bundle.branch}, this clone is on ${branch || 'no branch'}`;
    for (const commit of new Set([bundle.head, bundle.reviewer!.state.head])) {
        const why = await notInHistory(git, commit);
        if (why) return why;
    }
    return badState(bundle.reviewer!.state) ?? badFiles(bundle.reviewer!);
}

/** Why a full commit id is not this branch's HEAD or an ancestor of it, here. */
async function notInHistory(git: Git, commit: string): Promise<string | undefined> {
    const resolved = await git(['rev-parse', '--verify', '--quiet', `${commit}^{commit}`]);
    const ancestor = resolved.code === 0 && resolved.out === commit ? await git(['merge-base', '--is-ancestor', commit, 'HEAD']) : undefined;
    if (ancestor?.code === 0) return undefined;
    return `saved at ${commit.slice(0, 9)}, which is not in this branch's history here (a rebase, or a shallow clone)`;
}

/** The branch state's own fields, bounded as the reviewer writes them. */
function badState(state: BranchState): string | undefined {
    const text = (v: unknown) => typeof v === 'string' && v.length <= SHORT_TEXT;
    const ok = (state.mode === 'full' || state.mode === 'delta') && Number.isInteger(state.chain) && state.chain >= 0 && state.chain <= MAX_CHAIN
        && text(state.rulesHash) && text(state.reviewsKey) && (state.inputsKey === undefined || text(state.inputsKey));
    return ok ? undefined : 'its branch state is not the reviewer\'s';
}

function badFiles(reviewer: NonNullable<ReviewStateBundle['reviewer']>): string | undefined {
    const names = [reviewer.state.verdict, ...Object.keys(reviewer.files)];
    if (names.some(n => !VERDICT_FILE.test(n)) || !(reviewer.state.verdict in reviewer.files)) return 'its verdict files are not named as the reviewer names them';
    if (Object.keys(reviewer.content).some(k => !CONTENT_KEY.test(k))) return 'its content keys are not the reviewer\'s';
    return undefined;
}

/** The verdict into this clone's store, stamped now; content entries kept only when sound, never dated ahead of now. */
function writeVerdict(store: VerdictStore, branch: string, reviewer: NonNullable<ReviewStateBundle['reviewer']>): void {
    for (const [name, value] of Object.entries(reviewer.files)) store.writeJson(path.join(store.root, name), value);
    const verdict = path.join(store.root, reviewer.state.verdict);
    const { head, mode, chain, rulesHash, reviewsKey, inputsKey } = reviewer.state;
    const state: BranchState = { head, verdict, mode, chain, rulesHash, reviewsKey, ...(inputsKey !== undefined ? { inputsKey } : {}), at: new Date().toISOString() };
    store.writeJson(store.branchFile(branch), state);
    for (const [key, entry] of Object.entries(reviewer.content)) {
        if (!soundContent(entry) || store.contentEntry(key)) continue;
        const at = new Date(Math.min(Date.parse(entry.at), Date.now())).toISOString();
        store.recordContent(key, { verdict, head: entry.head, at, cited: entry.cited });
    }
}

function soundContent(entry: ContentEntry): boolean {
    const cited = entry?.cited;
    return OBJECT_ID.test(String(entry?.head)) && Number.isFinite(Date.parse(String(entry?.at)))
        && !!cited && typeof cited === 'object' && Object.values(cited).every(blob => blob === '' || OBJECT_ID.test(String(blob))); // '': not in the base
}
