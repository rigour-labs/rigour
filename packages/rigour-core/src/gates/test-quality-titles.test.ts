import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockFindFiles = vi.hoisted(() => vi.fn());
const mockReadFile = vi.hoisted(() => vi.fn());

vi.mock('../utils/scanner.js', () => ({
    FileScanner: { findFiles: mockFindFiles },
}));

vi.mock('fs-extra', () => ({
    default: {
        readFile: mockReadFile,
        pathExists: vi.fn().mockResolvedValue(false),
        pathExistsSync: vi.fn().mockReturnValue(false),
        readFileSync: vi.fn().mockReturnValue(''),
        readJson: vi.fn().mockResolvedValue(null),
        readdirSync: vi.fn().mockReturnValue([]),
    },
}));

import { TestQualityGate } from './test-quality.js';

describe('TestQualityGate titles: the test, and what is wrong with it', () => {
    const gate = new TestQualityGate();
    beforeEach(() => vi.clearAllMocks());

    it.each([
        ['src/api.test.ts', "describe('API', () => {\n    it('should fetch data', () => {\n        const data = fetchData();\n        console.log(data);\n    });\n});\n", 'Test "should fetch data" asserts nothing'],
        ['src/utils.test.ts', "it('does something', () => {\n});\n", 'Test "does something" has an empty body'],
        ['test_basic.py', 'def test_always_passes():\n    x = 1\n    assert True\n', 'Test "test_always_passes" asserts something that is always true'],
    ])('in %s', async (file, content, title) => {
        mockFindFiles.mockResolvedValue([file]);
        mockReadFile.mockResolvedValue(content);
        const [failure] = await gate.run({ cwd: '/project' });
        expect(failure.title).toBe(title);
        expect(failure.title).not.toBe('AI Test Quality');
    });

    it('counts the other tests the file holds with a problem', async () => {
        mockFindFiles.mockResolvedValue(['src/two.test.ts']);
        mockReadFile.mockResolvedValue("it('first', () => {\n});\nit('second', () => {\n});\n");
        const [failure] = await gate.run({ cwd: '/project' });
        expect(failure.title).toBe('Test "first" has an empty body (+1 more in this file)');
    });
});
