/** A new worktree's index comes from another checkout's: the same as one built there, with only the files that differ read. */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMBEDDING_TEXT_VERSION } from '../pattern-index/embeddings.js';
import { PatternIndexer, getDefaultIndexPath, loadPatternIndex, savePatternIndex } from '../pattern-index/indexer.js';
import type { PatternIndex } from '../pattern-index/types.js';
import { localStatePath } from '../utils/local-state.js';
import { ensureAutomaticIndex, getAutomaticIndexStatus, refreshAutomaticIndex } from './automatic-index.js';

let root: string;
let repo: string;
let linked: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
const write = (dir: string, rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
};
const load = async (cwd: string) => (await loadPatternIndex(getDefaultIndexPath(cwd))) as PatternIndex;
const names = (index: PatternIndex) => index.patterns.map(p => `${p.file}:${p.name}`).sort();

beforeEach(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'seed-index-')));
    repo = path.join(root, 'repo');
    linked = path.join(root, 'linked');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    write(repo, 'src/money.ts', 'export function formatMoney(cents: number): string { return String(cents / 100); }\n');
    write(repo, 'src/invoice.ts', "import { formatMoney } from './money';\nexport function invoiceTotal(cents: number): string { return formatMoney(cents); }\n");
    write(repo, 'src/gone.ts', 'export function goneSoon(): number { return 1; }\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'base');
    await ensureAutomaticIndex(repo, { backgroundSemantic: false });
    const index = await load(repo);
    await savePatternIndex({ ...index, embeddingTextVersion: EMBEDDING_TEXT_VERSION, patterns: index.patterns.map(p => ({ ...p, embedding: [0.5, 0.25] })) }, getDefaultIndexPath(repo));
    git(repo, 'worktree', 'add', '-q', '-b', 'side', linked);
});
afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('the index of a new worktree', () => {
    it('is what a full build there finds, with the vectors carried over, and nothing is read again at the next refresh', async () => {
        write(linked, 'src/money.ts', 'export function formatMoney(cents: number): string { return String(cents / 100); }\nexport function parseMoney(text: string): number { return Number(text) * 100; }\n');
        write(linked, 'src/tax.ts', 'export function taxOf(cents: number): number { return cents / 5; }\n');
        fs.rmSync(path.join(linked, 'src/gone.ts'));
        expect(await refreshAutomaticIndex(linked)).toBe(0);
        const seeded = await load(linked);
        expect(names(seeded)).toEqual(names(await new PatternIndexer(linked, { useEmbeddings: false }).buildIndex()));
        const vectors = Object.fromEntries(seeded.patterns.map(p => [p.name, p.embedding?.length ?? 0]));
        expect(vectors).toMatchObject({ formatMoney: 2, invoiceTotal: 2, parseMoney: 0, taxOf: 0 });
        expect(seeded.embeddingTextVersion).toBe(EMBEDDING_TEXT_VERSION);
        expect(seeded.rootDir).toBe(linked);
        expect(await refreshAutomaticIndex(linked)).toBe(0);
        const graph = JSON.parse(fs.readFileSync(localStatePath(linked, 'dependency-graph.json'), 'utf8'));
        expect(graph.edges).toEqual([{ from: 'src/invoice.ts', to: 'src/money.ts' }]);
        expect(graph.nodes.sort()).toEqual(['src/invoice.ts', 'src/money.ts', 'src/tax.ts']);
        // A change after that is seen by its time.
        const later = new Date(Date.now() + 5000);
        write(linked, 'src/tax.ts', 'export function vatOf(cents: number): number { return cents / 5; }\n');
        fs.utimesSync(path.join(linked, 'src/tax.ts'), later, later);
        expect(await refreshAutomaticIndex(linked)).toBe(1);
        expect(names(await load(linked))).toContain('src/tax.ts:vatOf');
    });

    it('serves an agent\'s first edit too, keeps search by meaning off where a person switched it off, and leaves an index that is there alone', async () => {
        const status = await getAutomaticIndexStatus(repo);
        expect(status.semantic).toBe('disabled');
        const build = vi.spyOn(PatternIndexer.prototype, 'buildIndex');
        const index = await ensureAutomaticIndex(linked, { backgroundSemantic: false });
        expect(build).not.toHaveBeenCalled();
        expect(names(index)).toEqual(['src/gone.ts:goneSoon', 'src/invoice.ts:invoiceTotal', 'src/money.ts:formatMoney']);
        await savePatternIndex({ ...index, patterns: [] }, getDefaultIndexPath(linked));
        await refreshAutomaticIndex(linked);
        expect((await load(linked)).patterns).toEqual([]);
    });

    it('is built from nothing where no checkout has one', async () => {
        fs.rmSync(getDefaultIndexPath(repo));
        expect(await refreshAutomaticIndex(linked)).toBe(0);
        expect(fs.existsSync(getDefaultIndexPath(linked))).toBe(false);
        expect(names(await ensureAutomaticIndex(linked, { backgroundSemantic: false }))).toContain('src/money.ts:formatMoney');
    });
});
