/**
 * A test file, by the conventions test runners use: by name (`x.test.ts`, `x.spec.ts`, `x.e2e.ts`, tsd's
 * `x.test-d.ts`; `x_test.go`, `test_x.py`, `conftest.py`, `x_spec.rb`, `XTest.java`, `XTests.cs`, `XTest.php`) or by
 * folder (`test/`, `tests/`, `__tests__/`, `__mocks__/`, `e2e/`, tsd's `test-d/`, RSpec's `spec/`). The one definition
 * every review check and the pattern index use, so they never disagree about a file.
 */
const BY_NAME = /\.(test|spec|e2e|test-d)\.([cm]?[jt]sx?|vue|svelte)$|_test\.(go|py|rb)$|(^|\/)(test_[^/]*|conftest)\.py$|_spec\.rb$|[a-z0-9](Tests?|TestCase|IT)\.(java|kt|cs|php)$/;
const BY_FOLDER = /(^|\/)(__tests__|__mocks__|tests?|test-d|e2e)\/|(^|\/)spec\/.*\.rb$/;

export function isTestFile(file: string): boolean {
    return BY_NAME.test(file) || BY_FOLDER.test(file);
}
