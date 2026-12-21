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
    put('a.test.ts', ["it('one', () => one());", 'it(title, () => smoke());'].join('\n'));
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
    put('a.test.ts', ['it(title, () => smoke());', "it('two', () => two());"].join('\n')); save();
    put('a.test.ts', 'it(title, () => smoke());');
    expect(compare()?.changes).toEqual([]);
});

it('treats a rename into a partly parsed file like an in-place edit', () => {
    const shared = Array.from({ length: 12 }, (_, i) => `const fixture${i} = { id: ${i}, label: 'fixture number ${i}' };`);
    put('a.test.ts', [...shared, "it('one', () => one());", "it('two', () => two());"].join('\n')); save();
    git('mv', 'a.test.ts', 'b.test.ts');
    put('b.test.ts', [...shared, "it('one', () => one());", 'it(title, () => smoke());'].join('\n'));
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

it('compares files that use it.each and test.each instead of giving up on them', async () => {
    const base = [
        "import { describe, it, test } from 'vitest';",
        "describe('parseRow', () => {",
        "  it.each([['a', 1], ['b', 2]])('parses %s', (input, n) => expect(parse(input)).toBe(n));",
        "  test.each`input | n\n${'c'} | ${3}`('reads $input', ({ input, n }) => expect(parse(input)).toBe(n));",
        "  it('rejects an empty row', () => expect(() => parse('')).toThrow());",
        "  describe.each([[1]])('with %i columns', cols => { it('keeps them', () => expect(cols).toBe(1)); });",
        '});',
    ];
    put('rows.test.ts', base.join('\n')); save();
    put('rows.test.ts', base.filter(line => !line.includes('rejects an empty row')).map(line => line.replace("it.each([['a'", "it.skip.each([['a'")).join('\n'));
    const result = compare();
    expect(result?.incomplete).toEqual([]);
    expect(result?.changes).toMatchObject([
        { change: 'skipped', after: { file: 'rows.test.ts', line: 3 } },
        { change: 'removed', before: { file: 'rows.test.ts', line: 6 } }, // the tagged table spans two lines
    ]);
    const review = await reviewChange({ cwd: repo, config: ConfigSchema.parse({}) });
    expect(review.advisory.filter(f => f.id === 'verification-integrity').map(f => f.severity)).toEqual(['medium', 'medium']);
    expect(review.status).toBe('PASS');
});

it('reports a skip added to a Python test, the shape of a test skipped to make CI pass', async () => {
    fs.mkdirSync(path.join(repo, 'vectordb/test'), { recursive: true });
    const test = ['import os', '', 'def test_delete_returns_count(client):', '    assert client.delete(ids=["a"]) == 1'];
    put('vectordb/test/test_delete.py', test.join('\n'));
    put('vectordb/test/test_get.py', ['import pytest', '', '@pytest.mark.skip(reason="flaky upstream")', 'def test_get(client):', '    assert client.get()'].join('\n'));
    save();
    put('vectordb/test/test_delete.py', [
        'import os', 'import pytest', '',
        '@pytest.mark.skipif(',
        '    os.environ.get("VECTORDB_RUST_BINDINGS_TEST_ONLY") == "1"',
        '    or os.environ.get("VECTORDB_INTEGRATION_TEST_ONLY") == "1",',
        '    reason="delete count differs in the Rust bindings",',
        ')',
        'def test_delete_returns_count(client):',
        '    assert client.delete(ids=["a"]) == 1',
        '',
        '# pytest.skip("not here"): a comment is not a skip',
    ].join('\n'));
    const result = compare();
    expect(result?.changes).toEqual([{ change: 'skipped', kind: 'test', after: { file: 'vectordb/test/test_delete.py', line: 4, declaration: '@pytest.mark.skipif(', group: '[]' } }]);
    const review = await reviewChange({ cwd: repo, config: ConfigSchema.parse({}) });
    expect(review.advisory.find(f => f.id === 'verification-integrity')).toMatchObject({ title: 'test skipped', severity: 'medium', line: 4 });
    expect(review.status).toBe('PASS');
});

it('takes a JS/TS skipIf or runIf on the platform or the runtime as a note, and any other skip, one on an environment variable included, as one to fix', async () => {
    // As for a Python skipif on sys.platform: a test turned off where it cannot run is not a test turned off.
    const plain = (line: string) => line.replace(/^(it|describe)\.(?:skip|.*?\))\((?='[^']*', \(\) =>)/, '$1(');
    const candidate = [
        "import os from 'node:os';",
        "import { describe, it } from 'vitest';",
        "it.skipIf(process.platform === 'win32')('links a folder', () => {});",
        "it.runIf(os.platform() !== 'win32')('runs a shell script', () => {});",
        "it.skipIf(Number(process.versions.node.split('.')[0]) < 22)('uses node:sqlite', () => {});",
        // An environment variable is how a failing test is hidden from CI: never a platform condition.
        "it.skipIf(process.env.CI)('off in CI', () => {});",
        "describe.skipIf(!process.env.DATABASE_URL)('with a database', () => { it('queries', () => {}); });",
        "it.skipIf(true)('always off', () => {});",
        "it.skip('turned off', () => {});",
        "it.skipIf(flaky)('off when flaky', () => {});",
        "it('moves', () => moved());",
    ];
    // Each test ran before the change: the change turns it off, on some platforms or for good.
    put('links.test.ts', candidate.map(plain).join('\n'));
    save();
    put('links.test.ts', candidate.join('\n'));
    const changes = compare()?.changes ?? [];
    expect(changes.map(c => [c.after?.declaration.split('(')[0], c.note ?? 'to fix'])).toEqual([
        ['it.skipIf', 'conditional'],
        ['it.runIf', 'conditional'],
        ['it.skipIf', 'conditional'],
        ['it.skipIf', 'to fix'],
        ['describe.skipIf', 'to fix'],
        ['it.skipIf', 'to fix'],
        ['it.skip', 'to fix'],
        ['it.skipIf', 'to fix'],
    ]);
    // A conditional skip the change only moved to another file is no change at all.
    save();
    const kept = fs.readFileSync(path.join(repo, 'links.test.ts'), 'utf8').split('\n').filter(line => !line.includes('links a folder')).join('\n');
    fs.writeFileSync(path.join(repo, 'links.test.ts'), kept);
    put('folders.test.ts', ["import { it } from 'vitest';", "it.skipIf(process.platform === 'win32')('links a folder', () => {});"].join('\n'));
    expect(compare()?.changes ?? []).toEqual([]);
    const review = await reviewChange({ cwd: repo, config: ConfigSchema.parse({}) });
    expect(review.status).toBe('PASS');
});

it('reports a new test only when it is skipped or focused for good, never one that runs only where its condition holds', () => {
    put('build.test.ts', ["import { describe, it, test } from 'vitest';", "it('builds', () => build());"].join('\n'));
    save();
    put('build.test.ts', [
        "import { describe, it, test } from 'vitest';",
        "it('builds', () => build());",
        "test.runIf(isBuild)('only the included chunk is in the import map', () => map());",
        "describe.runIf(isServe)('main', () => { test('denies', () => deny()); });",
        "it.skipIf(isWindows)('links a folder', () => link());",
        "it.skip('turned off', () => off());",
        "it.skipIf(true)('always off', () => off());",
        "it.only('focus', () => focus());",
    ].join('\n'));
    expect(compare()?.changes.map(c => [c.change, c.after?.declaration.split('(')[0]])).toEqual([
        ['skipped', 'it.skip'],
        ['skipped', 'it.skipIf'],
        ['focused', 'it.only'],
    ]);
});

it('reads a test retitled and extended in place as the same test, and reads a template-literal title', () => {
    const base = [
        "import { expect, test } from 'vitest';",
        "test('passes successful responses through', async () => { expect(await respond()).toBe('hello'); });",
        "test('applies PORT_HEADER when the forwarded host already includes the port', async () => {",
        "  vi.stubEnv('HOST_HEADER', 'x-forwarded-host');",
        "  for (const [host, expected] of [['example.com', 'https://example.com:8443/page'], ['[::1]:8443', 'https://[::1]:8443/page']]) {",
        "    expect(await fetchHost(host)).toBe(expected);",
        '  }',
        '});',
        'test(`handles ${format} input`, () => parse(format));',
        "test('closes the server', () => close());",
    ];
    put('handler.spec.ts', base.join('\n')); save();
    put('handler.spec.ts', base
        .map(line => line.replace('applies PORT_HEADER when the forwarded host already includes the port', 'applies PORT_HEADER only when the forwarded host has no port'))
        .map(line => line.replace("['[::1]:8443'", "['example.com:9443', 'https://example.com:9443/page'], ['[::1]:8443'"))
        .map(line => line.replace("test('closes the server', () => close());", "test('releases every socket', () => { for (const s of sockets) expect(s.destroyed).toBe(true); });"))
        .join('\n'));
    const result = compare();
    expect(result?.incomplete).toEqual([]);
    // The extended test is the same test; the last one, retitled with nothing of its body left, is a note, never "removed".
    expect(result?.changes).toMatchObject([{ change: 'possibly-moved', note: 'retitled', before: { line: 10 }, after: { line: 10 } }]);
});

it('reads skips in Node\'s built-in test runner: test.skip, a skip option, and a skip from the test context', () => {
    const base = [
        "import test, { describe, it } from 'node:test';",
        "test('reads the config', () => read());",
        "it('writes the config', () => write());",
        "test('uploads', async (t) => { await upload(); });",
        "test('links', (t) => { link(); });",
        "test('retries', { timeout: 100 }, () => retry());",
        "describe('cache', () => { it('evicts', () => evict()); });",
    ];
    put('config.test.mjs', base.join('\n')); save();
    put('config.test.mjs', [
        "import test, { describe, it } from 'node:test';",
        "test.skip('reads the config', () => read());",
        "it('writes the config', { skip: 'flaky on CI' }, () => write());",
        "test('uploads', async (t) => { t.skip(); await upload(); });",
        "test('links', (t) => { if (process.platform === 'win32') return t.skip('no symlinks'); link(); });",
        "test('retries', { timeout: 100, todo: true }, () => retry());",
        "describe('cache', { skip: true }, () => { it('evicts', () => evict()); });",
    ].join('\n'));
    expect(compare()?.changes.map(c => [c.change, c.kind, c.after?.line, c.note ?? 'to fix'])).toEqual([
        ['skipped', 'test', 2, 'to fix'],
        ['skipped', 'test', 3, 'to fix'],
        ['skipped', 'test', 4, 'to fix'],
        ['skipped', 'test', 5, 'conditional'],
        ['skipped', 'test', 6, 'to fix'],
        ['skipped', 'suite', 7, 'to fix'],
    ]);
});

it('reports a test run narrowed or made unable to fail in CI or pytest config', () => {
    fs.mkdirSync(path.join(repo, '.github/workflows'), { recursive: true });
    put('.github/workflows/test.yml', ['jobs:', '  test:', '    steps:', '      - run: pytest tests'].join('\n'));
    put('pyproject.toml', ['[tool.pytest.ini_options]', 'addopts = "-q"'].join('\n'));
    save();
    put('.github/workflows/test.yml', ['jobs:', '  test:', '    steps:', '      - run: pytest tests --deselect tests/test_api.py::test_retry', '        continue-on-error: true'].join('\n'));
    put('pyproject.toml', ['[tool.pytest.ini_options]', 'addopts = "-q -k \'not slow_upload\'"'].join('\n'));
    expect(compare()?.changes.map(c => [c.change, c.after?.file, c.after?.line])).toEqual([
        ['skipped', '.github/workflows/test.yml', 4],
        ['skipped', '.github/workflows/test.yml', 5],
        ['skipped', 'pyproject.toml', 2],
    ]);
});
