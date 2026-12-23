/** How a team writes its tests: where they live, what they are called, and what they are written with. */
import path from 'path';
import { extensionOf, isJs, withoutComments, type SourceFile } from './repo-files.js';
import type { Sighting, Trait, Wording } from './types.js';

/** What one test file shows, by trait. */
export interface TestFacts { file: string; shows: Array<[about: string, way: string | undefined]> }

const TEST_FOLDER = /(?:^|\/)(__tests__|tests?|specs?|e2e)\//;
const BROWSER = /['"](?:@playwright\/test|cypress|puppeteer|@wdio\/[\w-]+|detox)['"]|\bcy\.\w+\(|[.-]e2e\b|(?:^|\/)e2e\//;
const JS_RUNNERS: Array<[string, RegExp]> = [
    ['vitest', /from\s*['"]vitest['"]/], ['@jest/globals', /from\s*['"]@jest\/globals['"]/], ['node:test', /from\s*['"]node:test['"]|require\(['"]node:test['"]\)/],
    ['bun:test', /from\s*['"]bun:test['"]/], ['another', /from\s*['"](?:ava|tap|uvu|tape|mocha|jasmine|japa)['"]/],
];

export function testFacts({ file, text }: SourceFile): TestFacts {
    const extension = extensionOf(file);
    const code = withoutComments(text, extension);
    if (isJs(file)) return { file, shows: jsTest(file, code) };
    const read = OTHERS[extension];
    return { file, shows: read ? read(file, code) : [] };
}

function jsTest(file: string, code: string): TestFacts['shows'] {
    const its = /^\s*it(?:\.\w+)*\(/m.test(code);
    const tests = /^\s*test(?:\.\w+)*\(/m.test(code);
    if ((!its && !tests) || BROWSER.test(file) || BROWSER.test(code)) return [];
    const suffix = /\.(test|spec)\.[cm]?[jt]sx?$/.exec(file)?.[1];
    const folder = TEST_FOLDER.exec(file)?.[1];
    return [
        ['js-test-place', folder ? `${folder}/` : 'beside'],
        ['js-test-suffix', suffix && `.${suffix}`],
        ['js-test-runner', JS_RUNNERS.find(([, use]) => use.test(code))?.[0] ?? 'globals'],
        ['js-test-word', its && tests ? undefined : its ? 'it' : 'test'],
    ];
}

const OTHERS: Record<string, (file: string, code: string) => TestFacts['shows']> = {
    py: (_, code) => {
        const functions = /^(?:async )?def test_/m.test(code);
        const cases = /^class \w+\([\w.]*TestCase\)/m.test(code);
        const classes = /^class Test\w*(?:\(\))?:/m.test(code);
        const shown = [functions && 'functions', cases && 'unittest', classes && 'classes'].filter(Boolean) as string[];
        return shown.length ? [['py-test-style', shown.length === 1 ? shown[0] : undefined]] : [];
    },
    go: (file, code) => {
        if (!/^func Test\w*\(/m.test(code)) return [];
        const testify = /"github\.com\/stretchr\/testify\/(assert|require)"/.test(code);
        return [
            ['go-test-asserts', testify ? 'testify' : /"gotest\.tools|"github\.com\/onsi\/gomega"|"github\.com\/matryer\/is"|"github\.com\/frankban\/quicktest"/.test(code) ? 'another' : 'standard'],
            ['go-test-package', /^package \w+_test\b/m.test(code) ? 'outside' : path.posix.basename(file).startsWith('export_') ? undefined : 'inside'],
        ];
    },
    rb: (_, code) => {
        const named = /^\s*test\s+["']/m.test(code);
        const methods = /^\s*def test_/m.test(code);
        return named || methods ? [['rb-test-style', named && methods ? undefined : named ? 'test "…"' : 'def test_…']] : [];
    },
    php: (_, code) => {
        const pest = /^(?:it|test)\(\s*['"]/m.test(code);
        const attribute = /#\[Test\]|@test\b/.test(code);
        const camel = /function test[A-Z]\w*\(/.test(code);
        const snake = /function test_\w+\(/.test(code);
        const shown = [pest && 'Pest', attribute && '#[Test]', camel && 'testCamelCase', snake && 'test_snake_case'].filter(Boolean) as string[];
        return shown.length ? [['php-test-style', shown.length === 1 ? shown[0] : undefined]] : [];
    },
    java: (file, code) => {
        if (!/@Test\b/.test(code)) return [];
        const assertj = /import static org\.assertj\./.test(code);
        const others = /import static org\.(?:junit|hamcrest)\.[\w.]*(?:Assert|assert)/.test(code);
        return [
            ['java-test-name', /(Tests|Test|IT)\.java$/.exec(file)?.[1]],
            ...(assertj || others ? [['java-test-asserts', assertj && others ? undefined : assertj ? 'AssertJ' : 'another'] as [string, string | undefined]] : []),
        ];
    },
};

type Say = (way: string) => Wording | undefined;
interface Kind { about: string; files: string; within?: 'packages'; say: Say; written: RegExp; linted?: string[] }

const wordings = (table: Record<string, [text: string, does: string]>): Say => way => (table[way] ? { text: table[way][0], does: table[way][1], counted: 'test files' } : undefined);
const TEST_WRITTEN = /\b(?:vitest|jest|mocha|pytest|unittest|minitest|rspec|phpunit|pest|testify|assertj|junit)\b/i;

const KINDS: Kind[] = [
    {
        about: 'js-test-place', files: '*.{ts,tsx,js,jsx}', within: 'packages', written: /\btests?\b.*\b(?:beside|next to|alongside|co-?locat\w*|folder|directory|live|__tests__)\b|__tests__/i,
        say: way => way === 'beside'
            ? { text: 'Put a test beside the file it tests, not in a separate test folder.', does: 'sit beside the code they test, not in a test folder', counted: 'test files' }
            : { text: `Put tests in a \`${way}\` folder, not beside the code.`, does: `are in a \`${way}\` folder, not beside the code`, counted: 'test files' },
    },
    {
        about: 'js-test-suffix', files: '*.{ts,tsx,js,jsx}', written: /\.(?:test|spec)\b/, linted: ['consistent-test-filename'],
        say: way => ({ text: `Name test files \`*${way}.ts\`, not \`*${way === '.test' ? '.spec' : '.test'}.ts\`.`, does: `are named \`*${way}.*\``, counted: 'test files' }),
    },
    {
        about: 'js-test-runner', files: '*.{ts,tsx,js,jsx}', written: TEST_WRITTEN, linted: ['prefer-importing-vitest-globals', 'no-importing-vitest-globals', 'prefer-importing-jest-globals'],
        say: way => way === 'another' ? undefined : way === 'globals'
            ? { text: 'Use `describe`, `it` and `expect` in tests as globals; do not import them.', does: 'use the test runner\'s globals without importing them', counted: 'test files' }
            : { text: `Write tests with \`${way}\`, and import \`describe\`, \`it\` and \`expect\` from it.`, does: `import their test functions from \`${way}\``, counted: 'test files' },
    },
    {
        about: 'js-test-word', files: '*.{ts,tsx,js,jsx}', written: /`(?:it|test)\(?\)?`/, linted: ['consistent-test-it'],
        say: way => ({ text: `Write test cases with \`${way}(…)\`, not \`${way === 'it' ? 'test' : 'it'}(…)\`.`, does: `write their cases with \`${way}(…)\`, not \`${way === 'it' ? 'test' : 'it'}(…)\``, counted: 'test files' }),
    },
    {
        about: 'py-test-style', files: '*.py', written: TEST_WRITTEN, linted: ['PT'],
        say: wordings({
            functions: ['Write tests as plain `test_…` functions, not in classes.', 'write their tests as plain functions, not in classes'],
            unittest: ['Write tests as methods of a `unittest.TestCase` class.', 'write their tests in `unittest.TestCase` classes'],
            classes: ['Group tests in `Test…` classes, without `unittest.TestCase`.', 'group their tests in `Test…` classes'],
        }),
    },
    {
        about: 'go-test-asserts', files: '*.go', written: TEST_WRITTEN, linted: ['restricted:github.com/stretchr/testify'],
        say: wordings({
            testify: ['Check results in tests with testify (`require`, `assert`), not with `if` and `t.Errorf`.', 'check results with testify, not with `t.Errorf` alone'],
            standard: ['Check results in tests with `if` and `t.Errorf`, without an assertion library.', 'check results with `t.Errorf` alone, without an assertion library'],
        }),
    },
    {
        about: 'go-test-package', files: '*.go', written: /\b_test\b.*\bpackage|\bpackage\b.*_test\b|black-?box/i, linted: ['testpackage'],
        say: wordings({ outside: ['Put Go tests in the `<name>_test` package, so they use only what the package exports.', 'are in the `_test` package, outside the one they test'] }),
    },
    {
        about: 'rb-test-style', files: '*.rb', written: /\btest ['"]|\btest_\w/, linted: ['TestMethodName', 'Rails/ActiveSupportTestCase'],
        say: wordings({
            'test "…"': ['Write test cases as `test "what it does" do`, not as `def test_…` methods.', 'write their cases as `test "…" do`, not as `def test_…`'],
            'def test_…': ['Write test cases as `def test_…` methods, not as `test "…" do`.', 'write their cases as `def test_…`, not as `test "…" do`'],
        }),
    },
    {
        about: 'php-test-style', files: '*.php', written: TEST_WRITTEN, linted: ['php_unit_method_casing', 'php_unit_test_annotation'],
        say: wordings({
            Pest: ['Write tests with Pest (`it(\'…\', function () {})`), not as PHPUnit classes.', 'are written with Pest'],
            '#[Test]': ['Mark test methods with `#[Test]` instead of a `test` prefix.', 'mark their methods with `#[Test]`'],
            testCamelCase: ['Name test methods `testItDoesThis`, in camelCase with the `test` prefix.', 'name their methods in camelCase with a `test` prefix'],
            test_snake_case: ['Name test methods `test_it_does_this`, in snake_case with the `test` prefix.', 'name their methods in snake_case with a `test_` prefix'],
        }),
    },
    {
        about: 'java-test-name', files: '*.java', written: TEST_WRITTEN,
        say: wordings({ Tests: ['Name test classes `…Tests`, not `…Test`.', 'are named `…Tests`'], Test: ['Name test classes `…Test`, not `…Tests`.', 'are named `…Test`'] }),
    },
    {
        about: 'java-test-asserts', files: '*.java', written: TEST_WRITTEN,
        say: wordings({ AssertJ: ['Check results in tests with AssertJ (`assertThat(…).isEqualTo(…)`).', 'check results with AssertJ'] }),
    },
];

export function testTraits(facts: TestFacts[]): Trait[] {
    return KINDS.map(kind => ({
        ...kind,
        sightings: facts.flatMap(({ file, shows }): Sighting[] => shows.filter(([about]) => about === kind.about).map(([, way]) => ({ file, ways: way ? [way] : [] }))),
    }));
}
