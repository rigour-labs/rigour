import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import { ensureAutomaticIndex, getAutomaticIndexStatus, indexEditedFiles, recordIndexChoice, refreshAutomaticIndex, updateAutomaticIndexForFiles } from './automatic-index.js';
import { packVector } from '../pattern-index/embeddings.js';
import { getDefaultIndexPath, loadPatternIndex } from '../pattern-index/indexer.js';
import { embedIndex } from './embed-job.js';

describe('automatic incremental index', () => {
    const cwd = path.join(os.tmpdir(), `rigour-auto-index-${process.pid}`);
    afterEach(() => fs.remove(cwd));

    it('builds once and refreshes only changed files and their dependents', async () => {
        await fs.outputFile(path.join(cwd, 'src/value.ts'), 'export const value = 1;');
        await fs.outputFile(path.join(cwd, 'src/consumer.ts'), "import { value } from './value';\nexport const doubled = value * 2;");
        const baseline = await ensureAutomaticIndex(cwd, { backgroundSemantic: false });
        const untouched = baseline.files.find(file => file.path === 'src/consumer.ts')?.indexedAt;
        await fs.writeFile(path.join(cwd, 'src/value.ts'), 'export const value = 2;');
        const result = await updateAutomaticIndexForFiles(cwd, ['src/value.ts']);
        expect(result.affectedFiles.sort()).toEqual(['src/consumer.ts', 'src/value.ts']);
        expect(result.index.files.find(file => file.path === 'src/consumer.ts')?.indexedAt).not.toBe(untouched);
    });

    it('ignores changed-file paths outside the repository', async () => {
        await fs.outputFile(path.join(cwd, 'src/value.ts'), 'export const value = 1;');
        const baseline = await ensureAutomaticIndex(cwd, { backgroundSemantic: false });
        const result = await updateAutomaticIndexForFiles(cwd, [path.join(cwd, '..', 'outside.ts')]);

        expect(result.affectedFiles).toEqual([]);
        expect(result.index.patterns).toEqual(baseline.patterns);
    });

    it('keeps what is read again while the vectors are being made, and the vectors of what was there', async () => {
        await fs.outputFile(path.join(cwd, 'src/value.ts'), 'export function value() { return 1; }');
        await ensureAutomaticIndex(cwd, { backgroundSemantic: false });
        const embedding = embedIndex(cwd);
        await fs.outputFile(path.join(cwd, 'src/value.ts'), '// moved down\nexport function value() { return 2; }\nexport function later() { return 3; }');
        await indexEditedFiles(cwd, ['src/value.ts']);
        await embedding;
        const index = (await loadPatternIndex(getDefaultIndexPath(cwd)))!;
        expect(index.patterns.map(p => [p.name, p.line, p.embedding?.length])).toEqual([['value', 2, 384], ['later', 3, undefined]]);
        expect((await getAutomaticIndexStatus(cwd)).semantic).toBe('ready');
    });

    it('an index an earlier version wrote is read again whole by whatever meets it first, and keeps its vectors and what was chosen', async () => {
        await fs.outputFile(path.join(cwd, 'src/value.ts'), 'export function value() { return 1; }');
        await fs.outputFile(path.join(cwd, 'cmd/run.go'), 'package cmd\nfunc Run() {}\n');
        execFileSync('git', ['-C', cwd, 'init', '-q']);
        const now = await ensureAutomaticIndex(cwd, { backgroundSemantic: false });
        const vector = [0.1234, -0.5, ...new Array(382).fill(0)];
        // As 7.6.0 wrote one (numbers), and as the format before this one did (packed): one file, the vectors in it.
        const earlier = async (version: string, embedding: unknown) => {
            await fs.emptyDir(path.dirname(getDefaultIndexPath(cwd)));
            await fs.writeJson(getDefaultIndexPath(cwd), { version, embeddingTextVersion: 2, lastUpdated: now.lastUpdated, rootDir: cwd, patterns: now.patterns.filter(p => p.file === 'src/value.ts').map(p => ({ ...p, embedding })), stats: now.stats, files: now.files.filter(f => f.path === 'src/value.ts') });
        };
        for (const [version, embedding] of [['1.0.0', vector], ['2.0.0', packVector(vector)]] as const) for (const meet of [() => ensureAutomaticIndex(cwd, { backgroundSemantic: false }), () => refreshAutomaticIndex(cwd), () => updateAutomaticIndexForFiles(cwd, ['src/value.ts']), () => indexEditedFiles(cwd, ['src/value.ts'])]) {
            await earlier(version, embedding);
            await recordIndexChoice(cwd, now, false); // `rigour index --no-semantic`
            await meet();
            const index = (await loadPatternIndex(getDefaultIndexPath(cwd)))!;
            expect(index.version).toBe(now.version);
            expect(index.patterns.map(p => p.name).sort()).toEqual(['Run', 'value']);
            expect(index.patterns.find(p => p.name === 'value')?.embedding).toEqual(vector);
        }
        expect((await getAutomaticIndexStatus(cwd)).semantic).toBe('disabled');
    });
});
