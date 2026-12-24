import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDefaultIndexPath, loadPatternIndex, PatternIndexer, savePatternIndex } from '../pattern-index/indexer.js';
import { vectorsPath } from '../pattern-index/vectors.js';

/** Stands in for the on-device model: one dimension per idea, whatever word says it. */
const IDEAS = [/pause|debounce|settle/i, /weather|forecast/i, /invoice|bill/i, /avatar|picture/i];
vi.mock('../pattern-index/embeddings.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../pattern-index/embeddings.js')>();
    const generateEmbedding = async (text: string) => IDEAS.map(idea => (idea.test(text) ? 1 : 0));
    return { ...real, generateEmbedding, embedPattern: async (p: { name: string; type: string; description?: string }) => generateEmbedding(real.patternEmbeddingText(p)) };
});

const { buildBriefing, briefingText } = await import('./briefing.js');
const { goalMeaning } = await import('./existing-code.js');
const { likelyCode, namesByFile } = await import('./likely-code.js');

let repo: string;
const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
};
const names = async (goal: string, files: string[] = []) => namesByFile(likelyCode(repo, (await new PatternIndexer(repo).buildIndex()).patterns, { goal, files }));

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'likely-code-'));
    write('src/timing.ts', 'export function debounce(run: () => void) { return run; }\n');
    write('src/weather.ts', 'export function loadForecast(city: string) { return city; }\n');
    write('src/text/slugify.ts', 'export function slugify(title: string) { return title; }\n');
    write('app/users.rb', 'class UserStore\n  # Loads one account by its address.\n  def fetch_user_by_email(email)\n    email\n  end\n  def render\n    1\n  end\nend\n');
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('candidates by their words', () => {
    it('finds a name by other words for it, by its comment and in any language, methods with their class', async () => {
        expect(await names('turn the headline into a friendly url')).toEqual(['src/text/slugify.ts: slugify']);
        expect(await names('look up the account by email')).toEqual(['app/users.rb: UserStore.fetch_user_by_email']);
        expect(await names('render the page')).toEqual([]); // a method every class has says nothing
    });

    it('puts what stands beside the files a task names first, and never lists more than 8 files or a third home of one name', async () => {
        for (let i = 0; i < 12; i++) write(`src/area${i}/price.ts`, `export function showPrice${i}Label() { return ${i}; }\nexport function samePrice() { return ${i}; }\n`);
        const listed = await names('display the price label', ['src/area9/other.ts']);
        expect(listed).toHaveLength(8);
        expect(listed[0]).toMatch(/^src\/area9\/price\.ts/);
        expect(listed.join('\n').match(/samePrice/g)?.length ?? 0).toBeLessThanOrEqual(2);
    });
});

describe('candidates by meaning, with the on-device model', () => {
    it('lists the near ones beside one that stands out, and nothing when none does', async () => {
        const { patterns } = await new PatternIndexer(repo).buildIndex();
        const at = (scores: Record<string, number>) => namesByFile(likelyCode(repo, patterns.filter(p => p.name in scores).map(p => ({ ...p, embedding: [scores[p.name], Math.sqrt(1 - scores[p.name] ** 2)] })), { goal: 'zzz', meaning: [1, 0] })).map(line => line.split(': ')[1]);
        expect(at({ slugify: 0.35, debounce: 0.25, loadForecast: 0.15 })).toEqual(['slugify', 'debounce']);
        expect(at({ slugify: 0.28, debounce: 0.25 })).toEqual([]);
    });

    it('finds what shares no word with the task, only where the index holds vectors', async () => {
        const goal = 'hold on till keys settle';
        await savePatternIndex(await new PatternIndexer(repo).buildIndex(), getDefaultIndexPath(repo));
        expect(await goalMeaning(repo, goal)).toBeUndefined();
        expect(briefingText(buildBriefing(repo, { goal }))).not.toContain('debounce');

        await savePatternIndex(await new PatternIndexer(repo, { useEmbeddings: true }).buildIndex(), getDefaultIndexPath(repo));
        const meaning = await goalMeaning(repo, goal);
        expect(meaning).toEqual([1, 0, 0, 0]);
        expect(briefingText(buildBriefing(repo, { goal, meaning }))).toContain('src/timing.ts: debounce');
        expect(briefingText(buildBriefing(repo, { goal, meaning }))).not.toContain('loadForecast');
        // Each vector is kept packed, in a file of its own, and a reader gets back what was put in.
        expect(fs.readFileSync(getDefaultIndexPath(repo), 'utf8')).not.toContain('"embedding":');
        expect(Object.values(JSON.parse(fs.readFileSync(vectorsPath(getDefaultIndexPath(repo)), 'utf8')).vectors).every(v => typeof v === 'string')).toBe(true);
        expect((await loadPatternIndex(getDefaultIndexPath(repo)))!.patterns.find(p => p.name === 'debounce')!.embedding).toEqual([1, 0, 0, 0]);
    });
});
