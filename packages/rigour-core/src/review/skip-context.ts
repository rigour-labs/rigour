/**
 * Whether an added line in CI or test-runner config turns tests off, read with the lines around it. A flag that only
 * means "skip tests" next to a test runner (`continue-on-error`, `allow_failure`, `--ignore`, `if: false`) is a skip
 * there and nothing elsewhere: a lint step that ignores a rule, or a coverage upload allowed to fail, is not.
 */

const RUNNERS = String.raw`pytest|py\.test|unittest|tox|nox|jest|vitest|mocha|ava|go test|cargo (?:test|nextest)|(?:npm|pnpm|yarn|bun)(?: run)? test(?::[\w:-]+)?|bun test|rspec|phpunit|mvnw? [^\n]*\b(?:test|verify)|(?:\.\/)?gradlew? [^\n]*\btest|dotnet test|ctest|make test`;
/** What may stand before a runner's name on its command: `CI=1`, `time`, `xvfb-run`, then `npx`, `pnpm exec`, `yarn`, `uv run`, `coverage run -m`, `python3.11 -m`, `tox -e py --`. */
const LAUNCHER = String.raw`(?:\w+=\S*\s+)*(?:(?:time|xvfb-run(?:\s+-\S+)*)\s+)*(?:(?:npx|pnpx|bunx|exec)\s+|(?:pnpm|yarn|bun)(?:\s+(?:exec|dlx|run))?\s+|(?:uv|poetry|pipenv|hatch|pdm)\s+run\s+|coverage\s+run\s+(?:\S+\s+)*?-m\s+|python[\d.]*\s+-m\s+|tox\s+-e\s+\S+\s+(?:--\s+)?)?`;
/**
 * A test runner invoked as a command: at the start of a command (a line, a `run:` or `script:` value, a YAML list
 * item, after `&&`, `;`, `|` or tox's `commands =`, a package.json script) after any launcher, and followed by its
 * arguments. A word that only names one (a job called `pytest-lint`, codecov's `flags: pytest`, a step's `name:`, a
 * path, a comment) is not.
 */
const TEST_RUNNER = new RegExp(String.raw`(?:^|[;&|(]|\brun:|\bscript:|\bcommands\s*=|(?:^|\s)-\s|"[\w:.-]+"\s*:)\s*["']?\s*${LAUNCHER}(?:${RUNNERS})(?=\s|$|["';&|)])`, 'm');

/** Flags that only exist to leave tests out: a skip wherever they are. */
const SKIP_FLAG = /--deselect\b|--testPathIgnorePatterns\b/;
/** Flags that leave tests out when the command they are on runs tests. */
const LINE_FLAGS = new RegExp([
    /(?:^|\s)-k(?:\s+|=)(?:"[^"]*\bnot\b[^"]*"|'[^']*\bnot\b[^']*'|\S*\bnot\b)/.source,
    /--ignore(?:-glob)?[= ]/.source,
    /--exclude[= ]/.source,
].join('|'));
/** Settings that let tests fail or not run, when the step, job or section they are in runs tests. */
const BLOCK_SETTINGS = new RegExp([
    /\bcontinue-on-error:\s*true\b/.source,
    /\ballow_failure:\s*true\b/.source,
    /^\s*(?:-\s+)?if:\s*(?:false|\$\{\{\s*false\s*\}\})\s*$/.source,
    /\bignore_outcome\s*=\s*true\b/.source,
].join('|'));
/** A test command whose failure is swallowed: `pytest || true`, `npm test || exit 0`, `go test ./... || :`. */
const SWALLOWED = /\|\|\s*(?:true\b|exit 0\b|:(?=\s|$|;))/;

/** CI workflows, composite actions, and the files a test runner reads its options from. */
const CI_FILE = /(^|\/)(\.github\/workflows\/[^/]+|\.gitlab-ci|\.circleci\/config|azure-pipelines|bitbucket-pipelines|action)\.ya?ml$/;
const INI_FILE = /(^|\/)(pytest\.ini|tox\.ini|setup\.cfg|pyproject\.toml)$/;
const JS_CONFIG = /(^|\/)(jest|vitest)\.config\.[cm]?[jt]s$|(^|\/)vite\.config\.[cm]?[jt]s$/;
const PACKAGE_JSON = /(^|\/)package\.json$/;
const NOXFILE = /(^|\/)noxfile\.py$/;

/** A pytest section configures tests. A tox environment runs whatever its commands say: it counts when they run tests. */
const PYTEST_SECTION = /^\s*\[(?:pytest|tool:pytest|tool\.pytest[^\]]*)\]/;
const TOX_SECTION = /^\s*\[(?:testenv[^\]]*|tool\.tox[^\]]*)\]/;
/** Jest's settings that leave test files out, anywhere in its config; vitest's `exclude` only under `test`. */
const JEST_IGNORE = /^\s*["']?(testPathIgnorePatterns|modulePathIgnorePatterns)["']?\s*:/;
const EXCLUDE = /^\s*["']?exclude["']?\s*:/;
/** Settings with an `exclude` that is not about which tests run. */
const NOT_TESTS = /^\s*["']?(coverage|typecheck|benchmark|server|watch|deps|optimizeDeps|build|resolve)["']?\s*:/;
/** What a runner leaves out by default: listing it changes nothing. */
const DEFAULT_ENTRY = /^\s*(?:\.\.\.\s*(?:configDefaults\.exclude|defaultExclude)|["'`](?:<rootDir>)?\/?(?:\*\*\/)?node_modules\/?(?:\*\*)?\/?["'`])\s*,?\s*$/;

/** Whether this file's added lines are read as test config. */
export function isTestConfig(file: string): boolean {
    return CI_FILE.test(file) || INI_FILE.test(file) || JS_CONFIG.test(file) || PACKAGE_JSON.test(file) || NOXFILE.test(file);
}

/** Whether the added line at `index` (0-based) of `lines`, the file as the change leaves it, turns tests off. */
export function configSkip(file: string, lines: string[], index: number): boolean {
    const line = lines[index];
    if (/^\s*(#|\/\/)/.test(line)) return false;
    const command = commandAt(lines, index);
    if (SWALLOWED.test(line) && TEST_RUNNER.test(command.split(SWALLOWED)[0])) return true;
    if (JS_CONFIG.test(file) || PACKAGE_JSON.test(file)) return jsSkip(file, lines, index);
    if (SKIP_FLAG.test(line)) return true;
    if (INI_FILE.test(file)) return (LINE_FLAGS.test(line) || BLOCK_SETTINGS.test(line)) && inTestSection(lines, index);
    if (LINE_FLAGS.test(line)) return TEST_RUNNER.test(command);
    if (!BLOCK_SETTINGS.test(line)) return false;
    if (NOXFILE.test(file)) return TEST_RUNNER.test(command);
    return TEST_RUNNER.test(block(lines, index).join('\n'));
}

/** The command a line is part of: it joined with the lines a trailing `\` continues it from and onto. */
function commandAt(lines: string[], index: number): string {
    let start = index;
    while (start > 0 && /\\\s*$/.test(lines[start - 1])) start--;
    let end = index;
    while (end < lines.length - 1 && /\\\s*$/.test(lines[end])) end++;
    return lines.slice(start, end + 1).map(text => text.replace(/\\\s*$/, '')).join(' ');
}

/** In a JS runner's config (or package.json): a test-file ignore setting, or a script running tests with one of the flags. */
function jsSkip(file: string, lines: string[], index: number): boolean {
    const line = lines[index];
    if (PACKAGE_JSON.test(file) && TEST_RUNNER.test(line) && (SKIP_FLAG.test(line) || LINE_FLAGS.test(line))) return true;
    const chain = [line, ...ancestors(lines, index)];
    const keyAt = chain.findIndex(text => JEST_IGNORE.test(text) || EXCLUDE.test(text));
    if (keyAt < 0 || chain.slice(keyAt).some(text => NOT_TESTS.test(text))) return false;
    const key = chain[keyAt];
    const scope = chain.slice(keyAt + 1);
    const owned = JEST_IGNORE.test(key)
        ? !PACKAGE_JSON.test(file) || scope.some(text => /^\s*"jest"\s*:/.test(text))
        : !PACKAGE_JSON.test(file) && scope.some(text => /^\s*["']?test["']?\s*:/.test(text));
    return owned && listsSomething(keyAt === 0 ? line.slice(line.search(/:/) + 1) : line);
}

/**
 * Whether a key's value or an entry of its list names a path the runner would otherwise run: not the runner's own
 * default (`/node_modules/`, `...configDefaults.exclude`), and not the key line of a list written one entry per line.
 */
function listsSomething(text: string): boolean {
    const inside = /\[([^\]]*)\]?/.exec(text)?.[1] ?? text;
    const entries = inside.split(',').map(entry => entry.trim()).filter(entry => entry && entry !== '[' && entry !== ']');
    return entries.some(entry => !DEFAULT_ENTRY.test(entry));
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

/** Whether a line of a Python tool's config is in a pytest section, or in a tox environment whose commands run tests. */
function inTestSection(lines: string[], index: number): boolean {
    let start = index;
    while (start >= 0 && !/^\s*\[/.test(lines[start])) start--;
    if (start < 0) return false;
    if (PYTEST_SECTION.test(lines[start])) return true;
    if (!TOX_SECTION.test(lines[start])) return false;
    let end = start + 1;
    while (end < lines.length && !/^\s*\[/.test(lines[end])) end++;
    return lines.slice(start + 1, end).some(text => TEST_RUNNER.test(text.replace(/^\s*commands\s*=/, '')) || /^\s+\S/.test(text) && TEST_RUNNER.test(text.trim()));
}

function indent(line: string): number {
    return line.length - line.trimStart().length;
}
