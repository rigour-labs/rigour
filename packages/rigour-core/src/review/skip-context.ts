/**
 * Whether an added line in CI or test-runner config turns tests off, read with the lines around it. A flag that only
 * means "skip tests" next to a test runner (`continue-on-error`, `allow_failure`, `--ignore`, `if: false`) is a skip
 * there and nothing elsewhere: a lint step that ignores a rule, or a coverage upload allowed to fail, is not.
 */

/** A command that runs tests. */
export const TEST_RUNNER = /\b(?:pytest|py\.test|tox|nox|jest|vitest|mocha|ava|go test|cargo (?:test|nextest)|(?:npm|pnpm|yarn|bun)(?: run)? test(?::[\w:-]+)?|bun test|rspec|phpunit|mvn\b[^\n]*\b(?:test|verify)|gradlew? [^\n]*\btest|dotnet test|ctest|make test|python -m (?:pytest|unittest))\b/;

/** Flags that only exist to leave tests out: a skip wherever they are. */
const SKIP_FLAG = /--deselect\b|--testPathIgnorePatterns\b/;
/** Flags and settings that leave tests out or let them fail, when what they apply to runs tests. */
const SKIP_NEAR_RUNNER = new RegExp([
    /(?:^|\s)-k(?:\s+|=)(?:"[^"]*\bnot\b[^"]*"|'[^']*\bnot\b[^']*'|\S*\bnot\b)/.source,
    /--ignore(?:-glob)?[= ]/.source,
    /--exclude[= ]/.source,
    /\bcontinue-on-error:\s*true\b/.source,
    /\ballow_failure:\s*true\b/.source,
    /^\s*(?:-\s+)?if:\s*(?:false|\$\{\{\s*false\s*\}\})\s*$/.source,
    /\bignore_outcome\s*=\s*true\b/.source,
].join('|'));
/** A test command whose failure is swallowed: `pytest || true`, `npm test || exit 0`. */
const SWALLOWED = /\|\|\s*(?:true|exit 0|:)\b/;

/** CI workflows, composite actions, and the files a test runner reads its options from. */
const CI_FILE = /(^|\/)(\.github\/workflows\/[^/]+|\.gitlab-ci|\.circleci\/config|azure-pipelines|bitbucket-pipelines|action)\.ya?ml$/;
const INI_FILE = /(^|\/)(pytest\.ini|tox\.ini|setup\.cfg|pyproject\.toml)$/;
const JS_CONFIG = /(^|\/)(jest|vitest)\.config\.[cm]?[jt]s$|(^|\/)vite\.config\.[cm]?[jt]s$/;
const PACKAGE_JSON = /(^|\/)package\.json$/;
const NOXFILE = /(^|\/)noxfile\.py$/;

/** The sections of a Python tool's config that configure or run tests. */
const TEST_SECTION = /^\s*\[(?:pytest|tool:pytest|tool\.pytest[^\]]*|testenv[^\]]*|tox[^\]]*|tool\.tox[^\]]*)\]/;
/** Runner settings that leave test files out. */
const IGNORE_KEY = /^\s*["']?(testPathIgnorePatterns|modulePathIgnorePatterns|exclude)["']?\s*:/;
/** Settings with an `exclude` that is not about which tests run. */
const NOT_TESTS = /^\s*["']?(coverage|typecheck|benchmark|server|watch|deps|optimizeDeps|build|resolve)["']?\s*:/;

/** Whether this file's added lines are read as test config. */
export function isTestConfig(file: string): boolean {
    return CI_FILE.test(file) || INI_FILE.test(file) || JS_CONFIG.test(file) || PACKAGE_JSON.test(file) || NOXFILE.test(file);
}

/** Whether the added line at `index` (0-based) of `lines`, the file as the change leaves it, turns tests off. */
export function configSkip(file: string, lines: string[], index: number): boolean {
    const line = lines[index];
    if (/^\s*(#|\/\/)/.test(line)) return false;
    if (SWALLOWED.test(line) && TEST_RUNNER.test(line.split(SWALLOWED)[0])) return true;
    if (JS_CONFIG.test(file) || PACKAGE_JSON.test(file)) return jsSkip(file, lines, index);
    if (SKIP_FLAG.test(line)) return true;
    if (!SKIP_NEAR_RUNNER.test(line)) return false;
    if (NOXFILE.test(file)) return TEST_RUNNER.test(line);
    if (INI_FILE.test(file)) return inTestSection(lines, index);
    return TEST_RUNNER.test(block(lines, index).join('\n'));
}

/** In a JS runner's config (or package.json): a test-file ignore setting, or a script running tests with one of the flags. */
function jsSkip(file: string, lines: string[], index: number): boolean {
    const line = lines[index];
    if (PACKAGE_JSON.test(file) && TEST_RUNNER.test(line) && (SKIP_FLAG.test(line) || SKIP_NEAR_RUNNER.test(line))) return true;
    const chain = [line, ...ancestors(lines, index)];
    const keyAt = chain.findIndex(text => IGNORE_KEY.test(text));
    if (keyAt < 0 || chain.slice(keyAt).some(text => NOT_TESTS.test(text))) return false;
    // In package.json only the runner's own section: `exclude` means other things elsewhere.
    return !PACKAGE_JSON.test(file) || chain.slice(keyAt).some(text => /^\s*"(jest|vitest)"\s*:/.test(text));
}

/**
 * What a line applies to: a list item (`- run: …`) is its own step; any other line is part of its parent's block (a
 * step's `continue-on-error`, a job's `allow_failure`, a line of a `run: |` script).
 */
function block(lines: string[], index: number): string[] {
    if (/^\s*-\s/.test(lines[index])) return nested(lines, index);
    const parent = ancestors(lines, index)[0];
    return parent === undefined ? [lines[index]] : nested(lines, lines.lastIndexOf(parent, index));
}

/** A line and the lines nested under it. A list item's own keys sit two columns in from its dash. */
function nested(lines: string[], start: number): string[] {
    const depth = indent(lines[start]);
    const out = [lines[start]];
    for (let i = start + 1; i < lines.length; i++) {
        if (lines[i].trim() && (indent(lines[i]) <= depth || /^\s*-\s/.test(lines[i]) && indent(lines[i]) === depth)) break;
        out.push(lines[i]);
    }
    return out;
}

/** The lines enclosing line `index`, nearest first: each earlier line less indented than the one before. */
function ancestors(lines: string[], index: number): string[] {
    const found: string[] = [];
    let depth = indent(lines[index]);
    for (let i = index - 1; i >= 0 && depth > 0; i--) {
        if (!lines[i].trim() || indent(lines[i]) >= depth) continue;
        found.push(lines[i]);
        depth = indent(lines[i]);
    }
    return found;
}

function inTestSection(lines: string[], index: number): boolean {
    for (let i = index; i >= 0; i--) if (/^\s*\[/.test(lines[i])) return TEST_SECTION.test(lines[i]);
    return false;
}

function indent(line: string): number {
    return line.length - line.trimStart().length;
}
