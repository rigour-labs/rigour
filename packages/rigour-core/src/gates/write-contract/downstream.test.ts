/** Following past the hop bound: a write not judged unless the import graph proves none is reachable; never silent when it cannot. */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EDIT_BOUNDS } from './bounds.js';
import { downstreamJudgement } from './downstream.js';
import { LimitReached } from './shape.js';
import { Sources } from './sources.js';

let repo: string;
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
/** The builder, then `hops` modules each importing the last, with no write anywhere. */
const chain = (hops: number) => {
    write('src/build.ts', 'export function buildEvent(input: { id: string }) {\n  return { id: input.id };\n}\n');
    for (let i = 1; i <= hops; i++) write(`src/m${i}.ts`, i === 1 ? "import { buildEvent } from './build';\nexport const step1 = buildEvent;\n" : `import { step${i - 1} } from './m${i - 1}';\nexport const step${i} = step${i - 1};\n`);
    return ['src/build.ts', ...Array.from({ length: hops }, (_, i) => `src/m${i + 1}.ts`)];
};

/** Sources with the edit hook's bounds whose import graph runs out of time after `calls` lookups of importers. */
class OutOfTime extends Sources {
    private calls = 0;
    constructor(cwd: string, repoFiles: string[], private readonly allowed: number) {
        super(cwd, { changed: ['src/build.ts'], repo: repoFiles, bounds: EDIT_BOUNDS });
    }
    override importersOf(target: string): string[] {
        if (++this.calls > this.allowed) throw new LimitReached();
        return super.importersOf(target);
    }
}

beforeEach(() => { repo = fs.mkdtempSync(path.join(os.tmpdir(), 'write-contract-downstream-')); });
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('past the hop bound', () => {
    it('says nothing when the import graph proves no write is reachable', () => {
        const files = chain(6);
        expect(downstreamJudgement(['src/build.ts'], new Sources(repo, { changed: ['src/build.ts'], repo: files }), []).unjudged).toEqual([]);
    });

    it('counts a write not judged when the time runs out while walking the graph past the bound', () => {
        const files = chain(6);
        const lookups = 4; // importers of the builder, of hops 1 and 2, then one step of the walk past the bound
        const judged = downstreamJudgement(['src/build.ts'], new OutOfTime(repo, files, lookups), []);
        expect(judged.unjudged).toEqual([expect.objectContaining({ file: 'src/build.ts', reason: 'limit', note: expect.stringContaining('beyond 2 imports or 20 files') })]);
    });
});
