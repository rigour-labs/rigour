import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ConfigSchema } from '../types/index.js';
import { diffFromGit } from './git-diff.js';
import { reviewChange } from './review.js';
import { dismissFinding, findingKey } from './quiet.js';
import { compareTestDefinitions } from './verification-integrity.js';

let repo: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
const put = (file: string, code: string) => fs.writeFileSync(path.join(repo, file), code + '\n');
const save = () => { git('add', '.'); git('commit', '-qm', 'base'); };
const compare = () => compareTestDefinitions(repo, diffFromGit(repo));
beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'test-integrity-'));
    git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.com');
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

it('keeps a whole-file deletion advisory and honors its dismissal on the next review', async () => {
    put('charge.test.ts', "it('rejects duplicate billing', () => expect(charge()).toBe(false));");
    save();
    fs.unlinkSync(path.join(repo, 'charge.test.ts'));
    const input = { cwd: repo, config: ConfigSchema.parse({ review: { include_heuristics: true } }) };
    const hook = await reviewChange({ ...input, compareTests: false });
    expect(hook.testChanges).toBeUndefined();
    expect(Object.keys(hook.changedLines)).toEqual([]);
    const result = await reviewChange(input);
    expect(result.status).toBe('PASS');
    expect(result.testChanges?.changes).toMatchObject([{ change: 'removed', before: { file: 'charge.test.ts', line: 1 } }]);
    expect(result.report?.summary['verification-integrity']).toBe('NOTE');
    dismissFinding(repo, findingKey(result.advisory[0]), 'contract retired');
    expect((await reviewChange(input)).testChanges?.changes).toEqual([]);
});

it('reports one suite skip, a new focused test, and ignores existing skips and shadowed functions', () => {
    const before = "import * as v from 'vitest';\nv.describe('billing', () => {\n  v.it('pays', () => pay());\n});\nit.skip('old', () => {});";
    put('charge.test.ts', before); save();
    put('charge.test.ts', before.replace('v.describe(', 'v.describe.skip(') + "\nfit('focus', () => {});\nfunction unrelated(test) { test.only('local', fn); }");
    expect(compare()?.changes).toMatchObject([
        { change: 'skipped', kind: 'suite', before: { line: 2 }, after: { line: 2 } },
        { change: 'focused', kind: 'test' },
    ]);
});

it('matches a moved and retitled definition using its body', () => {
    put('old.test.ts', "test('old title', () => expect(pay()).toEqual(3));"); save();
    fs.unlinkSync(path.join(repo, 'old.test.ts'));
    put('new.test.ts', "it('new title', () => expect(pay()).toEqual(3));");
    expect(compare()).toMatchObject({ changes: [], incomplete: [] });
});

it('preserves evidence from complete files alongside an unsupported definition', () => {
    put('a.test.ts', "it('retired', () => a());"); put('b.test.ts', "it('kept', () => b());"); save();
    fs.unlinkSync(path.join(repo, 'a.test.ts')); put('b.test.ts', "it(name, () => b());");
    expect(compare()?.changes).toMatchObject([
        { change: 'removed', before: { file: 'a.test.ts' } },
        { change: 'possibly-moved', before: { file: 'b.test.ts' } },
    ]);
    expect(compare()?.incomplete.join(' ')).toContain('b.test.ts');
});

it('honors the disabled policy and generated headers', async () => {
    const source = "// @generated\nit('generated', () => 1);";
    put('a.test.ts', source); save(); put('a.test.ts', source.replace('it(', 'it.only('));
    expect(compare()).toBeUndefined();
    const config = ConfigSchema.parse({ gates: { verification_integrity: { enabled: false } } });
    expect((await reviewChange({ cwd: repo, config })).testChanges).toBeUndefined();
});

it('reports an unavailable base blob as incomplete', () => {
    const patch = 'diff --git a/a.test.ts b/a.test.ts\nindex abccdde..bccddef 100644\n--- a/a.test.ts\n+++ b/a.test.ts\n@@ -1 +1 @@\n-a\n+b\n';
    expect(compareTestDefinitions(repo, patch)?.incomplete.join(' ')).toContain('a.test.ts');
});

it('reads Git-quoted test paths, aliased declarations and a directory-scoped review', async () => {
    fs.mkdirSync(path.join(repo, 'spec'));
    const file = 'spec/café.test.ts';
    const code = "import { test as check } from '@jest/globals';\ncheck('refund', () => refund());";
    put(file, code); save(); put(file, code.replace("check('refund'", "check.skip('refund'"));
    const result = await reviewChange({ cwd: repo, files: ['./spec'], config: ConfigSchema.parse({}) });
    expect(result.testChanges?.changes).toMatchObject([{ change: 'skipped', after: { file, line: 2 } }]);
    expect(compareTestDefinitions(repo, diffFromGit(repo), undefined, ['spec/**'])).toBeUndefined();
});

it('compares CommonJS test aliases without a final newline and rejects truncated patches', () => {
    const file = path.join(repo, 'billing.test.cjs');
    const base = "const { it: check } = require('@jest/globals');\ncheck('charge', () => charge());";
    fs.writeFileSync(file, base); save(); fs.writeFileSync(file, base.replace("check('charge'", "check.only('charge'"));
    const diff = diffFromGit(repo);
    expect(compareTestDefinitions(repo, diff)?.changes).toMatchObject([{ change: 'focused' }]);
    expect(compareTestDefinitions(repo, diff.split('\n@@')[0])?.incomplete).toHaveLength(1);
});

it('compares a pure Git rename out of test discovery to its base definitions', async () => {
    put('billing.test.ts', "it('charges once', () => charge());"); save();
    git('mv', 'billing.test.ts', 'billing.disabled.ts');
    const result = await reviewChange({ cwd: repo, config: ConfigSchema.parse({}) });
    expect(result.testChanges?.changes).toMatchObject([{ change: 'removed', before: { file: 'billing.test.ts' } }]);
});

it('keeps separate dismissal keys for same-named tests and reports muted changes as notes', async () => {
    put('a.test.ts', [
        "describe('first', () => { it('checks charge', () => expect(charge()).toBe(1)); });",
        "describe('second', () => { it('checks charge', () => expect(charge()).toBe(2)); });",
    ].join('\n'));
    save();
    fs.unlinkSync(path.join(repo, 'a.test.ts'));
    const input = { cwd: repo, config: ConfigSchema.parse({}) };
    const result = await reviewChange(input);
    const findings = result.advisory.filter(f => f.id === 'verification-integrity');
    expect(findings).toHaveLength(2);
    expect(new Set(findings.map(findingKey)).size).toBe(2);
    dismissFinding(repo, findingKey(findings[0]), 'first check retired');
    fs.writeFileSync(path.join(repo, '.rigour', 'check-outcomes.json'), JSON.stringify({
        'verification-integrity: Base test no longer matched': { fixed: 0, dismissed: 5 },
    }));
    const muted = await reviewChange(input);
    expect(muted.testChanges?.changes).toEqual([]);
    expect(muted.report?.summary['verification-integrity']).toBe('NOTE');
});

it('reports base tests missing from a partly parsed candidate as possibly moved, not removed', async () => {
    put('a.test.ts', ["it('one', () => one());", "it('two', () => two());", "it('three', () => three());"].join('\n')); save();
    put('a.test.ts', ["it('one', () => one());", 'it(`smoke ${1}`, () => smoke());'].join('\n'));
    const result = compare();
    expect(result?.changes).toMatchObject([
        { change: 'possibly-moved', before: { file: 'a.test.ts', line: 2 } },
        { change: 'possibly-moved', before: { file: 'a.test.ts', line: 3 } },
    ]);
    expect(result?.incomplete.join(' ')).toContain('a.test.ts');
    const review = await reviewChange({ cwd: repo, config: ConfigSchema.parse({}) });
    expect(review.advisory.filter(f => f.id === 'verification-integrity').map(f => f.title)).toEqual(['Base test possibly moved or renamed', 'Base test possibly moved or renamed']);
    expect(review.status).toBe('PASS');
});

it('keeps silent about base tests when the base file itself cannot be fully read', () => {
    put('a.test.ts', ['it(`smoke ${1}`, () => smoke());', "it('two', () => two());"].join('\n')); save();
    put('a.test.ts', 'it(`smoke ${1}`, () => smoke());');
    expect(compare()?.changes).toEqual([]);
});

it('treats a rename into a partly parsed file like an in-place edit', () => {
    const shared = Array.from({ length: 12 }, (_, i) => `const fixture${i} = { id: ${i}, label: 'fixture number ${i}' };`);
    put('a.test.ts', [...shared, "it('one', () => one());", "it('two', () => two());"].join('\n')); save();
    git('mv', 'a.test.ts', 'b.test.ts');
    put('b.test.ts', [...shared, "it('one', () => one());", 'it(`smoke ${1}`, () => smoke());'].join('\n'));
    git('add', '.');
    const diff = diffFromGit(repo);
    expect(diff).toContain('rename from a.test.ts');
    expect(compareTestDefinitions(repo, diff)?.changes).toMatchObject([{ change: 'possibly-moved', before: { file: 'a.test.ts', line: 14 } }]);
});

it.each([['diff.noprefix'], ['diff.mnemonicPrefix']])('finds a new focused test when Git is set to %s', key => {
    git('config', key, 'true');
    put('a.test.ts', "it('pays', () => pay());"); save();
    put('a.test.ts', "it.only('pays', () => pay());");
    put('new.test.ts', "it.only('fresh', () => fresh());");
    expect(compare()?.changes).toMatchObject([
        { change: 'focused', after: { file: 'a.test.ts' } },
        { change: 'focused', after: { file: 'new.test.ts' } },
    ]);
});
