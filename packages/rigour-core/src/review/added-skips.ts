/**
 * Tests a change turns off where the JS/TS definition comparison cannot see it: a skip added in a Python test file
 * (`@pytest.mark.skipif(...)`, `pytest.skip(...)`, `self.skipTest(...)`), and a test run narrowed or made unable to
 * fail in CI or test-runner config (`--deselect`, `-k "not …"`, `continue-on-error: true`). Only added lines count: a
 * skip that was already there is the base's, not the change's.
 */
import { addedLines } from '../utils/diff.js';
import { isTestFile } from './test-files.js';
import type { TestChange } from './verification-integrity.js';

const PYTHON_TEST = /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/;

const PYTHON_SKIP = new RegExp([
    /^\s*@(?:pytest\.mark\.(?:skip|skipif|xfail)|unittest\.(?:skip|skipIf|skipUnless|expectedFailure))\b/.source,
    /\bpytest\.(?:skip|xfail)\s*\(/.source,
    /\bself\.skipTest\s*\(/.source,
    /\bcollect_ignore(?:_glob)?\b/.source,
].join('|'));

/** CI workflows and the files a test runner reads its options from. */
const TEST_CONFIG = /(^|\/)(\.github\/workflows\/[^/]+|\.gitlab-ci|\.circleci\/config|azure-pipelines|bitbucket-pipelines)\.ya?ml$|(^|\/)(pytest\.ini|tox\.ini|setup\.cfg|pyproject\.toml|noxfile\.py)$/;

const CONFIG_SKIP = new RegExp([
    /--deselect\b/.source,
    /(?:^|\s)-k\s+['"]?not\b/.source,
    /--ignore(?:-glob)?[= ]/.source,
    /--testPathIgnorePatterns\b/.source,
    /\bcontinue-on-error:\s*true\b/.source,
    /\ballow_failure:\s*true\b/.source,
    /\b(?:pytest|jest|vitest|go test|cargo test|npm (?:run )?test|pnpm (?:run )?test|yarn test)\b.*\|\|\s*true\b/.source,
].join('|'));

/** Whether a file's added lines are read for skips, and with which pattern. */
function skipPattern(file: string): RegExp | undefined {
    if (file.endsWith('.py') && (PYTHON_TEST.test(file) || isTestFile(file))) return PYTHON_SKIP;
    return TEST_CONFIG.test(file) ? CONFIG_SKIP : undefined;
}

/** The skips this diff adds, as test changes; `eligible` keeps only the files the review covers. */
export function addedSkips(diff: string, eligible: (files: string[]) => string[]): TestChange[] {
    const lines = addedLines(diff).filter(added => {
        const pattern = skipPattern(added.file);
        return !!pattern && !added.text.trimStart().startsWith('#') && pattern.test(added.text);
    });
    const covered = new Set(eligible([...new Set(lines.map(added => added.file))]));
    return lines.filter(added => covered.has(added.file)).map(added => ({
        change: 'skipped',
        kind: 'test',
        after: { file: added.file, line: added.line, declaration: added.text.trim().slice(0, 160), group: '[]' },
    }));
}
