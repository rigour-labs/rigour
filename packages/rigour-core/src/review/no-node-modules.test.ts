import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigSchema } from '../types/index.js';
import { readiness } from './readiness.js';
import { reviewChange } from './review.js';

/**
 * An enforcing review installs nothing from the pull request, so the checkout has no node_modules. What could only be
 * checked against installed packages says so, or reads the lockfile instead; nothing declared is reported missing,
 * and nothing that was not judged reads as a pass.
 */
let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
};
const config = ConfigSchema.parse({ version: 1, gates: { unused_exports: { enabled: false }, orphan_files: { enabled: false } } });
const LOCK = {
    name: 'fixture', lockfileVersion: 3, requires: true,
    packages: {
        '': { name: 'fixture', dependencies: { 'left-pad': '^1.3.0', '@acme/db': '^2.0.0' } },
        'node_modules/left-pad': { version: '1.3.0' },
        'node_modules/@acme/db': { version: '2.0.0' },
        'node_modules/@acme/db/node_modules/pg-wire': { version: '1.0.0' },
        'node_modules/transitive-dep': { version: '4.0.0' },
    },
};

beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'no-node-modules-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    write('package.json', JSON.stringify({ name: 'fixture', dependencies: { 'left-pad': '^1.3.0', '@acme/db': '^2.0.0' }, devDependencies: { typescript: '^5.0.0' } }));
    write('package-lock.json', JSON.stringify(LOCK));
    write('tsconfig.json', '{"compilerOptions":{"strict":true,"module":"esnext","target":"es2022","moduleResolution":"bundler"},"include":["src"]}\n');
    write('src/main.ts', 'export const main = 1;\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feature');
});
afterEach(() => { fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

const independent = async () => {
    git('add', '-A');
    git('commit', '-qm', 'change');
    return reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, typed: true, trustedRef: 'main' });
};
const imports = (result: Awaited<ReturnType<typeof reviewChange>>) => [...result.findings, ...result.advisory].filter(f => f.id === 'hallucinated-imports');

describe('an independent review of a checkout with no node_modules', () => {
    it('never reports a declared or a locked package as missing, and still blocks one that exists nowhere', async () => {
        write('src/use.ts', [
            "import pad from 'left-pad';",
            "import { connect } from '@acme/db';",
            "import wire from 'pg-wire';",
            "import dep from 'transitive-dep';",
            "import made from 'invented-helper-pkg';",
            'export const use = [pad, connect, wire, dep, made];',
            '',
        ].join('\n'));
        const result = await independent();
        const found = imports(result);
        expect(found).toHaveLength(1);
        expect(found[0].details).toContain("invented-helper-pkg' — Package 'invented-helper-pkg' not in package.json dependencies or the base branch's lockfile");
        for (const name of ['left-pad', '@acme/db', 'pg-wire', 'transitive-dep']) expect(found[0].details).not.toContain(`'${name}'`);
        expect(result.findings.some(f => f.id === 'hallucinated-imports')).toBe(true);
    }, 60_000);

    it('notes, never blocks, a specifier that cannot be a package name when the base tsconfig extends one not installed', async () => {
        // The extends is the base branch's own, not the pull request's.
        git('checkout', '-q', 'main');
        write('tsconfig.json', '{"extends":"@acme/tsconfig/base.json","include":["src"]}\n');
        git('commit', '-qam', 'shared tsconfig');
        git('checkout', '-q', 'feature');
        git('merge', '-q', 'main');
        write('src/use.ts', "import { db } from '~/db';\nexport const use = db;\n");
        const result = await independent();
        expect(result.findings.filter(f => f.id === 'hallucinated-imports')).toEqual([]);
        const note = imports(result)[0];
        expect(note.details).toContain('the tsconfig extends @acme/tsconfig/base.json, which is not installed');
        expect(note.severity).toBe('low');
    }, 60_000);

    const invented = "import made from 'invented-helper-pkg';\nexport const use = made;\n";
    const blocks = (result: Awaited<ReturnType<typeof reviewChange>>) => result.findings.some(f => f.id === 'hallucinated-imports' && f.details.includes('invented-helper-pkg'));

    it('still blocks a plausible package name declared and locked nowhere, whatever the tsconfig extends', async () => {
        // A: a shared base known to hold no paths.
        write('tsconfig.json', '{"extends":"@tsconfig/node20/tsconfig.json","include":["src"]}\n');
        write('src/use.ts', invented);
        expect(blocks(await independent())).toBe(true);
    }, 60_000);

    it('reads the tsconfig at the base: an extends the pull request adds turns nothing into a note', async () => {
        // B: the pull request adds an extends of a package that is nowhere, and an alias-shaped import too.
        write('tsconfig.json', '{"extends":["x-not-here"],"include":["src"]}\n');
        write('src/use.ts', `${invented}import { db } from '~/db';\nexport const other = db;\n`);
        const result = await independent();
        expect(blocks(result)).toBe(true);
        expect(result.findings.some(f => f.id === 'hallucinated-imports' && f.details.includes("'~/db'"))).toBe(true);
    }, 60_000);

    it('control: no extends, the invented package blocks', async () => {
        write('src/use.ts', invented);
        expect(blocks(await independent())).toBe(true);
    }, 60_000);

    it('never trusts a node_modules the pull request committed', async () => {
        write('node_modules/invented-helper-pkg/package.json', '{"name":"invented-helper-pkg","version":"1.0.0"}');
        git('add', '-f', 'node_modules');
        write('src/use.ts', invented);
        const result = await independent();
        expect(blocks(result)).toBe(true);
        expect(result.typedNotJudged).toContain("the project's dependencies are not installed");
    }, 60_000);

    it('never trusts a node_modules that is a link', async () => {
        fs.symlinkSync(path.parse(repo).root, path.join(repo, 'node_modules'));
        write('.gitignore', 'node_modules\n');
        write('src/use.ts', invented);
        const result = await independent();
        expect(blocks(result)).toBe(true);
        expect(result.report?.summary.redundancy).toBe('SKIP');
    }, 60_000);

    it('reports the typed checks as not judged, with the reason, never as a pass or a crash', async () => {
        write('src/use.ts', 'export interface Row { id: string; note?: string }\nexport const row: Row = { id: "a", note: "b" };\n');
        const result = await independent();
        expect(result.report?.summary.redundancy).toBe('SKIP');
        expect(result.typedNotJudged).toContain("the project's dependencies are not installed");
        expect(result.gateErrors).not.toContain('typed-checks-unavailable');
        expect(result.status).not.toBe('ERROR');
        const row = readiness({ review: result, reviewerAsked: false }).coverage.find(r => r.category === 'checks' && r.item === 'redundancy');
        expect(row).toMatchObject({ state: 'not verified', detail: expect.stringContaining('not judged') });
    }, 60_000);

    it('on a project that declares no dependencies, still runs the typed checks', async () => {
        write('package.json', JSON.stringify({ name: 'fixture' }));
        write('src/use.ts', 'export const use = 1;\n');
        const result = await independent();
        expect(result.report?.summary.redundancy).toBe('PASS');
        expect(result.typedNotJudged).toBeUndefined();
    }, 60_000);
});

describe('what counts as installed when the pull request could steer it', () => {
    const blocked = (result: Awaited<ReturnType<typeof reviewChange>>, name: string) => result.findings.find(f => f.id === 'hallucinated-imports' && f.details.includes(`'${name}'`));
    const inCi = async () => {
        git('add', '-A');
        git('commit', '-qm', 'change');
        const saved = process.env.GITHUB_ACTIONS;
        process.env.GITHUB_ACTIONS = 'true';
        try {
            return await reviewChange({ cwd: repo, config, source: { mode: 'base', base: 'main' }, typed: true });
        } finally {
            if (saved === undefined) delete process.env.GITHUB_ACTIONS; else process.env.GITHUB_ACTIONS = saved;
        }
    };

    it('reads the base branch\'s lockfile: a package only the pull request\'s lockfile names, undeclared, blocks', async () => {
        write('package-lock.json', JSON.stringify({ ...LOCK, packages: { ...LOCK.packages, 'node_modules/pr-only-dep': { version: '1.0.0' } } }));
        write('src/use.ts', "import dep from 'pr-only-dep';\nexport const use = dep;\n");
        const finding = blocked(await independent(), 'pr-only-dep');
        expect(finding?.details).toContain("not in package.json dependencies or the base branch's lockfile");
    }, 60_000);

    it('accepts a dependency the pull request declares in package.json, a change anyone reviewing it sees', async () => {
        write('package.json', JSON.stringify({ name: 'fixture', dependencies: { 'left-pad': '^1.3.0', '@acme/db': '^2.0.0', 'new-real-dep': '^3.0.0' }, devDependencies: { typescript: '^5.0.0' } }));
        write('package-lock.json', JSON.stringify({ ...LOCK, packages: { ...LOCK.packages, 'node_modules/new-real-dep': { version: '3.0.0' } } }));
        write('src/use.ts', "import dep from 'new-real-dep';\nexport const use = dep;\n");
        expect(imports(await independent())).toEqual([]);
    }, 60_000);

    it('in CI, never counts a name in the v1 dependencies section of a v3 lockfile, which npm ci ignores', async () => {
        write('package-lock.json', JSON.stringify({ ...LOCK, dependencies: { 'zz-invented-pkg': { version: '1.0.0' } } }));
        write('src/use.ts', "import made from 'zz-invented-pkg';\nexport const use = made;\n");
        expect(blocked(await inCi(), 'zz-invented-pkg')).toBeDefined();
    }, 60_000);

    it('in CI, never counts a package key hidden in a pnpm value that spans lines', async () => {
        fs.rmSync(path.join(repo, 'package-lock.json'));
        write('pnpm-lock.yaml', ["lockfileVersion: '9.0'", 'packages:', '  left-pad@1.3.0:', '    resolution: "{integrity: sha512-x', '  zz-invented-pkg@1.0.0:', '    end}"', ''].join('\n'));
        write('src/use.ts', "import made from 'zz-invented-pkg';\nexport const use = made;\n");
        expect(blocked(await inCi(), 'zz-invented-pkg')).toBeDefined();
    }, 60_000);

    it('never trusts a committed node_modules in another case on a case-insensitive filesystem', async () => {
        write('Node_Modules/zz-invented-pkg/package.json', '{"name":"zz-invented-pkg","version":"1.0.0"}');
        if (!fs.existsSync(path.join(repo, 'node_modules', 'zz-invented-pkg', 'package.json'))) return; // case-sensitive here: nothing to test
        git('add', '-f', 'Node_Modules');
        write('src/use.ts', "import made from 'zz-invented-pkg';\nexport const use = made;\n");
        expect(blocked(await independent(), 'zz-invented-pkg')).toBeDefined();
    }, 60_000);

    it('blocks a plausible package name in any case, even when the base tsconfig extends a package not installed', async () => {
        git('checkout', '-q', 'main');
        write('tsconfig.json', '{"extends":"@acme/tsconfig/base.json","include":["src"]}\n');
        git('commit', '-qam', 'shared tsconfig');
        git('checkout', '-q', 'feature');
        git('merge', '-q', 'main');
        write('src/use.ts', "import made from 'Zz-Invented-Pkg';\nexport const use = made;\n");
        expect(blocked(await independent(), 'Zz-Invented-Pkg')).toBeDefined();
    }, 60_000);
});

describe('files the repository ignores, in an independent review', () => {
    it('still resolve as imports: an ignored file exists, whatever the base reads', async () => {
        const ignoring = ConfigSchema.parse({ version: 1, ignore: ['src/gen/**'], gates: { unused_exports: { enabled: false }, orphan_files: { enabled: false } } });
        write('src/gen/client.ts', 'export const client = 1;\n');
        write('src/use.ts', "import { client } from './gen/client';\nexport const use = client;\n");
        git('add', '-A');
        git('commit', '-qm', 'change');
        const result = await reviewChange({ cwd: repo, config: ignoring, source: { mode: 'base', base: 'main' }, typed: true, trustedRef: 'main' });
        expect([...result.findings, ...result.advisory].filter(f => f.id === 'hallucinated-imports')).toEqual([]);
    }, 60_000);
});
