import { describe, expect, it } from 'vitest';
import { testDefinitions } from './test-definitions.js';

describe('testDefinitions on vitest\'s other forms', () => {
    it('reads it.skipIf and it.runIf as skipped, test.for as a test, and a title held in a const', () => {
        const text = [
            "import { describe, it, test } from 'vitest';",
            "const TITLE = 'parses %s';",
            "it.skipIf(process.platform === 'win32')('links a folder', () => {});",
            "it.runIf(process.env.CI)('uploads', () => {});",
            "test.for([['a', 1]])('reads %s', ([input, n]) => {});",
            'it.each(rows)(TITLE, row => {});',
        ].join('\n');
        const { definitions, partial } = testDefinitions('rows.test.ts', text);
        expect(partial).toBe(false);
        expect(definitions.map(d => [d.name, d.mode, d.line])).toEqual([
            ['links a folder', 'skip', 3],
            ['uploads', 'skip', 4],
            ['reads %s', 'normal', 5],
            ['parses %s', 'normal', 6],
        ]);
    });

    it('still reads a title that is not a string or a const string as an incomplete file', () => {
        expect(testDefinitions('a.test.ts', "import { it } from 'vitest';\nlet title = 'x';\nit(title, () => {});").partial).toBe(true);
    });

    it('reads a template-literal title, a platform flag such as isWindows as a platform condition, and where each skip comes from', () => {
        const text = [
            "import { it, test } from 'vitest';",
            'it(`parses ${kind} rows`, () => {});',
            "it.skipIf(isWindows)('links a folder', () => {});",
            "it.runIf(process.env.CI)('uploads', () => {});",
            "it.skip('off', () => {});",
            "test('later', { todo: true }, () => {});",
        ].join('\n');
        const { definitions, partial } = testDefinitions('rows.test.ts', text);
        expect(partial).toBe(false);
        expect(definitions.map(d => [d.name, d.mode, d.modeFrom ?? '', d.conditional ?? false])).toEqual([
            ['parses ${…} rows', 'normal', '', false],
            ['links a folder', 'skip', 'condition', true],
            ['uploads', 'skip', 'condition', false],
            ['off', 'skip', 'modifier', false],
            ['later', 'skip', 'modifier', false],
        ]);
    });

    it('reads a test made with fixtures by test.extend as a test, and the extend call as no definition', () => {
        const text = [
            "import { describe, test as baseTest } from 'vitest';",
            'const test = baseTest.extend<{ dir: string }>({ dir: async ({}, use) => use(\'/tmp\') });',
            "describe('lock', () => { test('writes a record', ({ dir }) => {}); test.skip('reads it back', () => {}); });",
        ].join('\n');
        const { definitions, partial } = testDefinitions('lock.spec.ts', text);
        expect(partial).toBe(false);
        expect(definitions.map(d => [d.kind, d.name, d.mode])).toEqual([['suite', 'lock', 'normal'], ['test', 'writes a record', 'normal'], ['test', 'reads it back', 'skip']]);
    });
});

describe('testDefinitions with a timeout after the test function', () => {
    it('keeps the function as the body, never the timeout', () => {
        const text = [
            "import { it } from 'vitest';",
            "it('reads the file', async () => { expect(read()).toBe('a'); }, 10_000);",
            "it('writes the file', writesTheFile, 5000);",
            "it('takes options first', { timeout: 5000 }, () => { expect(1).toBe(1); });",
        ].join('\n');
        const { definitions } = testDefinitions('io.test.ts', text);
        expect(definitions.map(d => [d.name, d.body])).toEqual([
            ['reads the file', "async () => { expect(read()).toBe('a'); }"],
            ['writes the file', 'writesTheFile'],
            ['takes options first', '() => { expect(1).toBe(1); }'],
        ]);
    });
});
