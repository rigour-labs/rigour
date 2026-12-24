/** Following past the hop bound: a write not judged unless the import graph proves none is reachable; never silent when it cannot. */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(repo, { recursive: true, force: true });
});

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

describe('the run\'s own budgets', () => {
    it('names the parse budget when a run would parse more files than it allows', () => {
        write('src/home.ts', 'export const home = 1;\n');
        for (let i = 0; i <= 1000; i++) write(`src/m${i}.ts`, `export const m${i} = ${i};\n`);
        const sources = new Sources(repo, { changed: ['src/home.ts'] });
        const home = sources.home('src/home.ts', 'export const home = 1;\n');
        const parseAll = () => { for (let i = 0; i <= 1000; i++) sources.imported(home, `./m${i}`); };
        expect(parseAll).toThrow(expect.objectContaining({ note: 'too far to follow: more than 1000 files parsed in one run' }));
    });

    it('names the time allowed when a run runs out of it, pointing the hook at `rigour check`', () => {
        const sources = new Sources(repo, { changed: ['src/build.ts'], bounds: EDIT_BOUNDS, budgetMs: 0 });
        // The clock is held still for the first check: with no time allowed, a millisecond passing between its two
        // reads of the clock would already be past the deadline.
        const now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        sources.checkTime();
        clock.mockReturnValue(now + 1);
        expect(() => sources.checkTime()).toThrow(expect.objectContaining({ note: 'too far to follow: past the 0 ms allowed; run `rigour check`' }));
    });
});
