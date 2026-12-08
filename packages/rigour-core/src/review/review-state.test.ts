import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readLedger, reviewedKeys } from './ledger.js';
import { acknowledgeReview } from './review-ack.js';
import { exportReviewState, importReviewState, parseReviewState, type ReviewStateBundle } from './review-state.js';
import { defaultExec } from './reviewer/exec.js';
import { VerdictStore } from './reviewer/store.js';

let root: string;
let first: string;
let second: string;
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
const store = async (dir: string) => (await VerdictStore.open(dir, defaultExec))!;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-state-'));
    first = path.join(root, 'first');
    second = path.join(root, 'second');
    fs.mkdirSync(path.join(first, 'src'), { recursive: true });
    git(first, 'init', '-q', '-b', 'main');
    git(first, 'config', 'user.email', 'dev-a@example.com');
    git(first, 'config', 'user.name', 'dev-a');
    fs.writeFileSync(path.join(first, 'src/orders.ts'), 'export function save(order: string) {\n  return order.trim();\n}\n');
    git(first, 'add', '-A');
    git(first, 'commit', '-qm', 'base');
    git(first, 'checkout', '-qb', 'feat/orders');
    fs.writeFileSync(path.join(first, 'src/orders.ts'), 'export function save(order: string) {\n  return order.trim().toLowerCase();\n}\n');
    git(first, 'commit', '-qam', 'lowercase');
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

/** The first clone's agent run: an ack, and a reviewer verdict on the branch's head with a content entry. */
async function firstRun(): Promise<ReviewStateBundle> {
    expect(acknowledgeReview(first, { file: 'src/orders.ts', function: 'save', verdict: 'no_issue', note: 'checked the trim and lowercase order' }).ok).toBe(true);
    const s = await store(first);
    const head = git(first, 'rev-parse', 'HEAD');
    const verdict = s.verdictPath(head, 'abcdef0123456789');
    s.writeJson(verdict, { findings: [], inputs: { head, fingerprint: 'abcdef0123456789' } });
    s.writeJson(s.openPath(verdict), [{ id: 'i1', issue: 'returns before the lock' }]);
    s.recordBranch('feat/orders', { head, verdict, mode: 'full', rulesHash: 'r', reviewsKey: 'k', inputsKey: 'i' });
    s.recordContent('0123456789abcdef', { verdict, head, at: new Date().toISOString(), cited: {} });
    return exportReviewState(first);
}

/** A throwaway clone of the same pull request's branch. */
function cloneAt(ref = 'feat/orders'): void {
    execFileSync('git', ['clone', '-q', first, second]);
    git(second, 'checkout', '-q', ref);
}

describe('review state across throwaway clones', () => {
    it('carries acks and the branch\'s verdict into a fresh clone, keyed by branch, head and tree', async () => {
        const bundle = parseReviewState(JSON.stringify(await firstRun()));
        expect(bundle).toMatchObject({ branch: 'feat/orders', head: git(first, 'rev-parse', 'HEAD'), tree: git(first, 'rev-parse', 'HEAD^{tree}') });
        cloneAt();
        expect(reviewedKeys(second)).toEqual([]); // what a cloud agent's next run had before
        expect(await importReviewState(second, bundle)).toEqual({ acks: { added: 1, known: 0 }, verdict: 'imported' });
        expect(reviewedKeys(second)).toEqual([expect.objectContaining({ file: 'src/orders.ts', function: 'save', hash: readLedger(first)[0].hash })]);
        const s = await store(second);
        const state = s.branchState('feat/orders')!;
        expect(path.dirname(state.verdict)).toBe(s.root); // the verdict lives in this clone's store now
        expect(s.readJson(s.openPath(state.verdict))).toEqual([{ id: 'i1', issue: 'returns before the lock' }]);
        expect(s.contentEntry('0123456789abcdef')?.verdict).toBe(state.verdict);
        // The same file again adds nothing.
        expect(await importReviewState(second, bundle)).toEqual({ acks: { added: 0, known: 1 }, verdict: 'skipped', reason: 'this clone already has a verdict as new or newer' });
        expect(readLedger(second)).toHaveLength(1);
    });

    it('takes the verdict to a later commit on the branch (a delta builds on it), not to another branch', async () => {
        const bundle = await firstRun();
        cloneAt();
        fs.writeFileSync(path.join(second, 'src/orders.ts'), 'export function save(order: string) {\n  return order.trim().toUpperCase();\n}\n');
        git(second, '-c', 'user.email=dev-a@example.com', '-c', 'user.name=dev-a', 'commit', '-qam', 'upper');
        expect((await importReviewState(second, bundle)).verdict).toBe('imported');
        fs.rmSync(second, { recursive: true, force: true });
        cloneAt('main');
        expect(await importReviewState(second, bundle)).toEqual({ acks: { added: 1, known: 0 }, verdict: 'skipped', reason: 'saved on feat/orders, this clone is on main' });
        expect((await store(second)).branchState('feat/orders')).toBeUndefined();
    });

    it('skips a verdict saved at a commit this history does not have, or with files the reviewer would not name', async () => {
        const bundle = await firstRun();
        cloneAt();
        const elsewhere = await importReviewState(second, { ...bundle, head: 'f'.repeat(40) });
        expect(elsewhere.verdict).toBe('skipped');
        expect(elsewhere.reason).toMatch(/not in this branch's history here/);
        const sneaky = { ...bundle, reviewer: { ...bundle.reviewer!, files: { ...bundle.reviewer!.files, '../../hooks/pre-push': 'x' } } };
        expect(await importReviewState(second, sneaky)).toMatchObject({ verdict: 'skipped', reason: 'its verdict files are not named as the reviewer names them' });
        expect(fs.existsSync(path.join(second, '.git', 'hooks', 'pre-push'))).toBe(false);
    });

    it('takes no verdict whose commit is not a full commit id: HEAD, a branch name or a short id would name whatever is here', async () => {
        const bundle = await firstRun();
        cloneAt();
        const sha = bundle.head;
        for (const head of ['HEAD', 'feat/orders', sha.slice(0, 12), `${sha}^{tree}`, `${sha}~0`]) {
            const forged = { ...bundle, head, reviewer: { ...bundle.reviewer!, state: { ...bundle.reviewer!.state, head } } };
            expect(await importReviewState(second, forged)).toMatchObject({ verdict: 'skipped', reason: expect.stringMatching(/not a full commit id/) });
            expect(() => parseReviewState(JSON.stringify(forged))).toThrow(/not a full commit id/);
        }
        const stateOnly = { ...bundle, reviewer: { ...bundle.reviewer!, state: { ...bundle.reviewer!.state, head: 'HEAD' } } };
        expect(await importReviewState(second, stateOnly)).toMatchObject({ verdict: 'skipped', reason: expect.stringMatching(/not a full commit id/) });
        const tree = git(first, 'rev-parse', 'HEAD^{tree}'); // a full id, but not a commit
        expect((await importReviewState(second, { ...bundle, head: tree })).verdict).toBe('skipped');
        expect((await store(second)).branchState('feat/orders')).toBeUndefined();
    });

    it('stamps the verdict with the time it was imported here, so a bundle from the future blocks no later import', async () => {
        const bundle = await firstRun();
        cloneAt();
        const future = { ...bundle, reviewer: { ...bundle.reviewer!, state: { ...bundle.reviewer!.state, at: '2999-01-01T00:00:00.000Z' } } };
        const before = Date.now();
        expect((await importReviewState(second, future)).verdict).toBe('imported');
        const at = Date.parse((await store(second)).branchState('feat/orders')!.at);
        expect(at).toBeGreaterThanOrEqual(before);
        expect(at).toBeLessThanOrEqual(Date.now());
        // A later commit's verdict is still taken.
        fs.writeFileSync(path.join(first, 'src/orders.ts'), 'export function save(order: string) {\n  return order;\n}\n');
        git(first, 'commit', '-qam', 'later');
        const s = await store(first);
        const head = git(first, 'rev-parse', 'HEAD');
        const verdict = s.verdictPath(head, 'abcdef0123456789');
        s.writeJson(verdict, { findings: [], inputs: { head, fingerprint: 'abcdef0123456789' } });
        s.recordBranch('feat/orders', { head, verdict, mode: 'delta', rulesHash: 'r', reviewsKey: 'k', inputsKey: 'i' });
        const later = await exportReviewState(first);
        git(second, 'pull', '-q', '--ff-only', 'origin', 'feat/orders');
        expect((await importReviewState(second, later)).verdict).toBe('imported');
        expect((await store(second)).branchState('feat/orders')!.head).toBe(head);
    });

    it('bounds every other field it writes or compares: the mode, the chain, content entries and ack times', async () => {
        const bundle = await firstRun();
        cloneAt();
        const odd = { ...bundle, reviewer: { ...bundle.reviewer!, state: { ...bundle.reviewer!.state, mode: 'everything' } } } as unknown as ReviewStateBundle;
        expect(await importReviewState(second, odd)).toMatchObject({ verdict: 'skipped', reason: expect.stringMatching(/state/) });
        const content = Object.fromEntries(Object.entries(bundle.reviewer!.content).map(([k, e]) => [k, { ...e, at: '2999-01-01T00:00:00.000Z' }]));
        expect((await importReviewState(second, { ...bundle, reviewer: { ...bundle.reviewer!, content } })).verdict).toBe('imported');
        expect(Date.parse((await store(second)).contentEntry('0123456789abcdef')!.at)).toBeLessThanOrEqual(Date.now());
        const futureAck = { ...bundle.ledger[0], at: '2999-01-01T00:00:00.000Z', hash: 'f'.repeat(16) };
        expect((await importReviewState(second, { ...bundle, ledger: [futureAck] })).acks).toEqual({ added: 0, known: 0 });
    });

    it('refuses a file that is not a review state, and leaves out entries that are not acks', async () => {
        expect(() => parseReviewState('{"kind":"other"}')).toThrow(/not a Rigour review state file/);
        expect(() => parseReviewState(JSON.stringify({ kind: 'rigour-review-state', version: 2 }))).toThrow(/this Rigour reads version 1/);
        const bundle = await firstRun();
        cloneAt();
        const junk = { ...bundle, ledger: [...bundle.ledger, { file: 'x', verdict: 'approve' }] } as unknown as ReviewStateBundle;
        expect((await importReviewState(second, junk)).acks).toEqual({ added: 1, known: 0 });
    });
});
