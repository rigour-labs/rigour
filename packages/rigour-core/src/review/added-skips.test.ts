import { describe, expect, it } from 'vitest';
import { addedSkips } from './added-skips.js';

/** A diff that adds `lines` as the whole of a new file, and the file as the change leaves it. */
function newFiles(files: Record<string, string[]>) {
    const diff = Object.entries(files).map(([file, lines]) =>
        `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(l => `+${l}`).join('\n')}\n`).join('');
    return { diff, read: (file: string) => files[file]?.join('\n') };
}
const skipped = (files: Record<string, string[]>) => {
    const { diff, read } = newFiles(files);
    return addedSkips(diff, paths => paths, read).map(c => `${c.after!.file}:${c.after!.line}${c.note ? ` ${c.note}` : ''}`);
};

describe('skips in CI and runner settings', () => {
    it('counts continue-on-error, allow_failure, --ignore and if: false only where tests run', () => {
        expect(skipped({
            '.github/workflows/ci.yml': [
                'jobs:',
                '  lint:',
                '    steps:',
                '      - run: ruff check --ignore E501 .',
                '      - uses: codecov/codecov-action@v4',
                '        continue-on-error: true',
                '      - run: eslint . --ignore-pattern dist',
                '  test:',
                '    steps:',
                '      - run: pytest tests --ignore=tests/slow',
                '        continue-on-error: true',
                '      - run: npm test',
                '        if: false',
                '      - run: ruff check --ignore E501 .',
            ],
            '.gitlab-ci.yml': ['lint:', '  script: flake8 .', '  allow_failure: true', 'unit:', '  script: go test ./...', '  allow_failure: true'],
        })).toEqual(['.github/workflows/ci.yml:10', '.github/workflows/ci.yml:11', '.github/workflows/ci.yml:13', '.gitlab-ci.yml:6']);
    });

    it('counts -k with not anywhere, a swallowed test failure, vitest --exclude and jest --testPathIgnorePatterns', () => {
        expect(skipped({
            '.github/workflows/test.yml': [
                'jobs:',
                '  test:',
                '    steps:',
                '      - run: pytest -k "api and not retry"',
                '      - run: pytest tests || true',
                '      - run: npm test || exit 0',
                '      - run: npx vitest run --exclude "tests/e2e/**"',
                '      - run: npx jest --testPathIgnorePatterns flaky',
                '      - run: ./deploy.sh || true',
            ],
        })).toEqual([4, 5, 6, 7, 8].map(line => `.github/workflows/test.yml:${line}`));
    });

    it('reads a composite action like a workflow', () => {
        expect(skipped({ '.github/actions/test/action.yml': ['runs:', '  using: composite', '  steps:', '    - run: pytest', '      continue-on-error: true', '      shell: bash'] }))
            .toEqual(['.github/actions/test/action.yml:5']);
    });

    it('counts a test ignore in a JS runner\'s config and in package.json, not a coverage exclude or another tool\'s', () => {
        expect(skipped({
            'vitest.config.ts': [
                'export default defineConfig({',
                '  test: {',
                "    exclude: [...configDefaults.exclude, 'tests/flaky/**'],",
                '    coverage: {',
                "      exclude: ['scripts/**'],",
                '    },',
                '  },',
                '});',
            ],
            'jest.config.js': ['module.exports = {', '  testPathIgnorePatterns: [', "    '/flaky/',", '  ],', '  modulePathIgnorePatterns: ["<rootDir>/dist"],', '};'],
            'package.json': [
                '{',
                '  "scripts": {',
                '    "test": "vitest run --exclude tests/slow",',
                '    "lint": "eslint . --ignore-pattern dist"',
                '  },',
                '  "jest": {',
                '    "testPathIgnorePatterns": ["/e2e/"]',
                '  },',
                '  "exclude": ["dist"]',
                '}',
            ],
            'tsconfig.json': ['{', '  "exclude": ["tests"]', '}'],
        })).toEqual(['vitest.config.ts:3', 'jest.config.js:3', 'jest.config.js:5', 'package.json:3', 'package.json:7']);
    });

    it('reads --ignore in a Python tool\'s config only in its test section', () => {
        expect(skipped({
            'setup.cfg': ['[flake8]', 'extend-ignore = E501', 'addopts = --ignore=build', '[tool:pytest]', 'addopts = --ignore=tests/slow'],
        })).toEqual(['setup.cfg:5']);
    });
});

describe('skip settings that are not skips (round 2)', () => {
    it('needs the runner on the same command for --ignore, --exclude and -k, a \\ continuation included', () => {
        expect(skipped({
            '.github/workflows/ci.yml': [
                'jobs:',
                '  test:',
                '    steps:',
                '      - run: |',
                '          ruff check --ignore E501 .',
                '          pytest tests \\',
                '            --ignore=tests/slow',
                '          pytest -q \\',
                '            || true',
                '          go test ./... || :',
            ],
        })).toEqual(['.github/workflows/ci.yml:7', '.github/workflows/ci.yml:9', '.github/workflows/ci.yml:10']);
    });

    it('counts a tox environment only when its commands run tests', () => {
        expect(skipped({
            'tox.ini': ['[testenv:lint]', 'commands = ruff check .', 'ignore_outcome = true', '[testenv:py]', 'commands = pytest tests', 'ignore_outcome = true'],
        })).toEqual(['tox.ini:6']);
    });

    it('reads a runner only where it runs: not a job named after one, a codecov flag or a path', () => {
        expect(skipped({
            '.github/workflows/ci.yml': [
                'jobs:',
                '  pytest-lint:',
                '    continue-on-error: true',
                '    steps:',
                '      - run: ruff check .',
                '  upload:',
                '    steps:',
                '      - uses: codecov/codecov-action@v4',
                '        continue-on-error: true',
                '        with:',
                '          flags: pytest',
                '          files: ./coverage/jest/lcov.info',
            ],
        })).toEqual([]);
    });

    it('leaves the runner\'s defaults and a plugin\'s exclude alone; counts each entry of a list written one per line', () => {
        expect(skipped({
            'jest.config.js': ['module.exports = {', "  testPathIgnorePatterns: ['/node_modules/'],", '};'],
            'vite.config.ts': ['export default defineConfig({', '  plugins: [react({ exclude: /stories/ })],', '  test: {', "    exclude: [...configDefaults.exclude, 'e2e/**'],", '  },', '});'],
            'vitest.config.ts': ['export default defineConfig({', '  plugins: [', '    react({', "      exclude: ['**/*.stories.tsx'],", '    }),', '  ],', '});'],
        })).toEqual(['vite.config.ts:4']);
    });
});

describe('a runner behind a launcher (round 3)', () => {
    const step = (run: string, extra: string[] = []) => ({ '.github/workflows/ci.yml': ['jobs:', '  test:', '    steps:', `      - run: ${run}`, ...extra] });
    it.each([
        ["pnpm vitest run --exclude 'e2e/**'"],
        ["pnpm exec vitest run --exclude 'e2e/**'"],
        ["pnpm dlx vitest run --exclude 'e2e/**'"],
        ['yarn jest || true'],
        ['bun run vitest --exclude e2e'],
        ['coverage run -m pytest -k "not slow"'],
        ['CI=1 pytest --ignore=tests/slow'],
        ['python3.11 -m pytest || true'],
        ['uv run pytest -k "not slow"'],
        ['hatch run pytest --ignore=tests/slow'],
        ['tox -e py -- pytest -k "not slow"'],
        ['time pytest || true'],
        ['xvfb-run -a npx jest || true'],
    ])('reads %s as a test command', run => {
        expect(skipped(step(run))).toEqual(['.github/workflows/ci.yml:4']);
    });

    it('reads continue-on-error on a job whose step runs coverage run -m pytest', () => {
        expect(skipped({ '.github/workflows/ci.yml': ['jobs:', '  test:', '    continue-on-error: true', '    steps:', '      - run: coverage run -m pytest'] }))
            .toEqual(['.github/workflows/ci.yml:3']);
    });

    it('still reads no runner in a job name, a codecov flag, a step name or a comment', () => {
        expect(skipped({
            '.github/workflows/ci.yml': [
                'jobs:',
                '  pytest-lint:',
                '    continue-on-error: true',
                '    steps:',
                '      - name: "pytest coverage upload"',
                '        uses: codecov/codecov-action@v4',
                '        continue-on-error: true',
                '        with:',
                '          flags: pytest',
                '      # runs pytest later',
                '      - run: ruff check .',
            ],
        })).toEqual([]);
    });
});

describe('skips in Python tests', () => {
    it('counts pytestmark, its list form, importorskip and a bare @mark.skip after from pytest import mark', () => {
        expect(skipped({
            'tests/test_a.py': ['import pytest', 'pytestmark = pytest.mark.skip(reason="broken")', 'def test_a():', '    assert True'],
            'tests/test_b.py': ['import pytest', 'pytestmark = [', '    pytest.mark.asyncio,', '    pytest.mark.skipif(True, reason="x"),', ']'],
            'tests/test_c.py': ['import pytest', 'np = pytest.importorskip("numpy")'],
            'tests/test_d.py': ['from pytest import fixture, mark', '', '@mark.skip(reason="later")', 'def test_d():', '    assert True'],
        })).toEqual(['tests/test_a.py:2', 'tests/test_b.py:4', 'tests/test_c.py:2 conditional', 'tests/test_d.py:3']);
    });

    it('keeps a platform or version skip as a note', () => {
        expect(skipped({
            'tests/test_e.py': ['import sys', 'import pytest', '', '@pytest.mark.skipif(', '    sys.platform == "win32",', '    reason="no fork",', ')', 'def test_e():', '    assert True'],
        })).toEqual(['tests/test_e.py:4 conditional']);
    });

    it('reads only the skip call\'s own text for a platform condition', () => {
        expect(skipped({
            'tests/test_g.py': [
                'import os, sys, pytest',
                "@pytest.mark.skip(reason='flaky')",
                'def test_g():',
                '    assert os.name',
                '@pytest.mark.skipif(sys.platform == "win32", reason="x")',
                'def test_h():',
                '    assert True',
            ],
        })).toEqual(['tests/test_g.py:2', 'tests/test_g.py:5 conditional']);
    });

    it('reads a bare mark as its line alone, and counts brackets outside strings only', () => {
        expect(skipped({
            'tests/test_p.py': [
                'import pytest',
                '@pytest.mark.skip',
                "@pytest.mark.parametrize('plat', ['win32', 'linux'])",
                'def test_p(plat):',
                '    assert plat',
                "@pytest.mark.skip(reason='flaky :(')",
                "@pytest.mark.parametrize('plat', ['darwin'])",
                'def test_q(plat):',
                '    assert plat',
            ],
        })).toEqual(['tests/test_p.py:2', 'tests/test_p.py:6']);
    });

    it('pairs each removed skip with one added line at most: the rest are new skips', () => {
        const diff = [
            'diff --git a/tests/test_m.py b/tests/test_m.py',
            '--- a/tests/test_m.py',
            '+++ b/tests/test_m.py',
            '@@ -1,2 +1,7 @@',
            '-@pytest.mark.skip(reason="flaky")',
            ' def test_one():',
            '+@pytest.mark.skip(reason="flaky")',
            '+def test_two():',
            '+@pytest.mark.skip(reason="flaky")',
            '+def test_three():',
            '+@pytest.mark.skip(reason="flaky")',
            '     assert True',
            '',
        ].join('\n');
        const after = ['def test_one():', '@pytest.mark.skip(reason="flaky")', 'def test_two():', '@pytest.mark.skip(reason="flaky")', 'def test_three():', '@pytest.mark.skip(reason="flaky")', '    assert True'];
        expect(addedSkips(diff, paths => paths, () => after.join('\n')).map(c => [c.after!.line, c.note ?? 'new'])).toEqual([[2, 'moved'], [4, 'new'], [6, 'new']]);
    });

    it('keeps a skip the change moved as a note', () => {
        const diff = [
            'diff --git a/tests/test_f.py b/tests/test_f.py',
            '--- a/tests/test_f.py',
            '+++ b/tests/test_f.py',
            '@@ -1,4 +1,4 @@',
            '-@pytest.mark.skip(reason="flaky")',
            ' def test_one():',
            '     assert True',
            '+@pytest.mark.skip(reason="flaky")',
            ' def test_two():',
            '',
        ].join('\n');
        const after = ['def test_one():', '    assert True', '@pytest.mark.skip(reason="flaky")', 'def test_two():'];
        expect(addedSkips(diff, paths => paths, () => after.join('\n')).map(c => [c.after!.line, c.note])).toEqual([[3, 'moved']]);
    });
});
