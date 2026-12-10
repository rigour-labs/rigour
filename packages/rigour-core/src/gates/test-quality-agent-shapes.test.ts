/**
 * Test-quality false alarms seen on pull requests written by coding agents: real tests reported as having no assertion.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockFindFiles = vi.hoisted(() => vi.fn());
const mockReadFile = vi.hoisted(() => vi.fn());

vi.mock('../utils/scanner.js', () => ({ FileScanner: { findFiles: mockFindFiles } }));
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

async function issuesIn(file: string, content: string) {
    mockFindFiles.mockResolvedValue([file]);
    mockReadFile.mockImplementation(async (p: string) => (p.replace(/\\/g, '/').endsWith(file) ? content : Promise.reject(new Error('ENOENT'))));
    return new TestQualityGate().run({ cwd: '/project' });
}

describe('test-quality on tests written by coding agents', () => {
    beforeEach(() => vi.clearAllMocks());

    it('reads a Python test whose multi-line signature closes at column 0 (Black) to the end of its body', async () => {
        const failures = await issuesIn('tests/test_budget.py', `from pathlib import Path


def test_budget_rollover_keeps_remaining_spend(
    tmp_path: Path,
    monkeypatch,
) -> None:
    result = rollover(tmp_path, limit=3)
    assert result == 3


async def test_budget_reset(
    client,
) -> None:
    response = await client.post("/budget/reset")
    assert response.status_code == 200
`);
        expect(failures).toHaveLength(0);
    });

    it('still flags a Python test with a multi-line signature and no assertion', async () => {
        const failures = await issuesIn('tests/test_budget.py', `def test_budget_rollover(
    tmp_path,
) -> None:
    rollover(tmp_path, limit=3)
`);
        expect(failures).toHaveLength(1);
        expect(failures[0].details).toContain('no-assertion');
    });

    it('counts the functions imported by name from node:assert/strict as assertions', async () => {
        const failures = await issuesIn('src/reflog.test.ts', `import { describe, it } from "node:test";
import { deepEqual, equal, match } from "node:assert/strict";
import { ok as isOk } from "assert";
import { parseReflog } from "./reflog.ts";

describe("parseReflog", () => {
  it("returns the branches in order", () => {
    deepEqual(parseReflog("a"), ["main"]);
  });

  it("counts the entries", () => {
    equal(parseReflog("a").length, 1);
  });

  it("names the branch", () => {
    match(parseReflog("a")[0], /main/);
  });

  it("parses at all", () => {
    isOk(parseReflog("a"));
  });
});
`);
        expect(failures).toHaveLength(0);
    });

    it('counts node assert used through a namespace import, a require, or its strict export', async () => {
        const failures = await issuesIn('src/branches.test.ts', `import { describe, it } from "node:test";
import * as a from "node:assert/strict";
import { strict as A } from "node:assert";
const { equal: same } = require("node:assert/strict");
const assert = require("assert");
import { listBranches } from "./branches.ts";

describe("listBranches", () => {
  it("lists them", () => {
    a.equal(listBranches().length, 2);
  });

  it("lists main first", () => {
    A.deepEqual(listBranches()[0], "main");
  });

  it("lists something", () => {
    same(listBranches().length > 0, true);
  });

  it("returns at all", () => {
    assert(listBranches());
  });
});
`);
        expect(failures).toHaveLength(0);
    });

    it('counts Node assert bound as a default, a renamed strict call, or a strict taken from require', async () => {
        const test = (name: string, call: string) => `it("${name}", () => {\n  ${call};\n});\n`;
        const forms: Record<string, string> = {
            default: `import check from "assert/strict";\n${test('x', 'check.deepEqual(parse("a"), [1])')}`,
            strictCall: `import { strict as A } from "node:assert";\n${test('x', 'A(parse("a"))')}`,
            requireWhole: `const A = require("node:assert").strict;\n${test('x', 'A.match(parse("a"), /a/)')}`,
            requireDestructure: `const { equal, strict: S } = require("assert");\n${test('x', 'equal(parse("a"), 1)')}${test('y', 'S.ok(parse("b"))')}`,
        };
        for (const [form, code] of Object.entries(forms)) expect(await issuesIn(`src/${form}.test.ts`, code), form).toHaveLength(0);
    });

    it('does not count AssertionError from Node assert as an assertion', async () => {
        const failures = await issuesIn('src/errors.test.ts', `import { AssertionError } from "node:assert";

it("builds an error", () => {
  new AssertionError({ message: "x" });
});
`);
        expect(failures).toHaveLength(1);
    });

    it('does not count a call on a namespace of another module as an assertion', async () => {
        const failures = await issuesIn('src/branches.test.ts', `import { describe, it } from "node:test";
import * as a from "./branches.ts";

describe("listBranches", () => {
  it("lists them", () => {
    a.listBranches();
  });
});
`);
        expect(failures).toHaveLength(1);
        expect(failures[0].details).toContain('no-assertion');
    });

    it('does not count a name imported from another module that merely shares an assert function name', async () => {
        const failures = await issuesIn('src/math.test.ts', `import { equal } from "./math";

it("compares", () => {
  equal(1, 1);
});
`);
        expect(failures).toHaveLength(1);
        expect(failures[0].details).toContain('no-assertion');
    });
});
