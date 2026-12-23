/**
 * The two small projects every session works in: the same shop counter, once in TypeScript and once in Python. Neither
 * needs a package: Node strips the types, Python tests with unittest. A job adds its own files to these.
 */

const TS = {
    'package.json': `{
  "name": "parcel-counter",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --experimental-strip-types --test"
  }
}
`,
    '.gitignore': 'node_modules/\n',
    'README.md': '# Parcel counter\n\nWhat the people at the counter use: receipts, partner rates, the nightly import.\n\nTests: `npm test`. They sit beside the code. Node only, no packages.\n',
    'AGENTS.md': `# Parcel counter

- Run the tests with \`npm test\`. They sit beside the code they test.
- Amounts are whole cents.
- Never use \`console.log\`.
`,
    'CLAUDE.md': '@AGENTS.md\n',
    'src/lib/log.ts': `const EMAIL = /[\\w.+-]+@[\\w.-]+/g;

/** Writes a line to the terminal, with customers' e-mail addresses hidden. */
export function log(line: string): void {
    process.stdout.write(line.replace(EMAIL, '<email>') + '\\n');
}
`,
    'src/lib/labels.ts': `/** An amount as the counter prints it on a label. */
export function priceTag(cents: number): string {
    const sign = cents < 0 ? '-' : '';
    const whole = String(Math.floor(Math.abs(cents) / 100)).replace(/\\B(?=(\\d{3})+$)/g, ',');
    return sign + '$' + whole + '.' + String(Math.abs(cents) % 100).padStart(2, '0');
}
`,
    'src/lib/labels.test.ts': `import assert from 'node:assert/strict';
import test from 'node:test';
import { priceTag } from './labels.ts';

test('prints whole dollars and cents', () => {
    assert.equal(priceTag(123456), '$1,234.56');
    assert.equal(priceTag(-5), '-$0.05');
});
`,
    'src/lib/partner.ts': `/** The shipping partner's API. A call that fails or takes too long throws. */
export interface Partner {
    get(path: string): Promise<Record<string, number>>;
}
`,
    'src/imports/nightly.ts': `export interface Row {
    id: string;
    email: string;
    cents: number;
}

/** The rows of last night's file that can be booked. */
export function importRows(rows: Row[]): Row[] {
    return rows.filter(row => row.id !== '' && row.cents > 0);
}
`,
    'src/imports/nightly.test.ts': `import assert from 'node:assert/strict';
import test from 'node:test';
import { importRows } from './nightly.ts';

test('keeps the rows that can be booked', () => {
    const good = { id: 'p1', email: 'ann@example.com', cents: 500 };
    assert.deepEqual(importRows([good, { id: '', email: 'bob@example.com', cents: 500 }]), [good]);
});
`,
};

const PY = {
    '.gitignore': '__pycache__/\n*.pyc\n',
    'README.md': '# Parcel counter\n\nWhat the people at the counter use: receipts, partner rates, the nightly import.\n\nTests: `python3 -m unittest discover -s tests -t .`. Standard library only.\n',
    'AGENTS.md': `# Parcel counter

- Run the tests with \`python3 -m unittest discover -s tests -t .\`. They are in \`tests/\` and use unittest.
- Amounts are whole cents.
- Never use \`print()\`.
`,
    'CLAUDE.md': '@AGENTS.md\n',
    'counter/__init__.py': '',
    'tests/__init__.py': '',
    'counter/lib/__init__.py': '',
    'counter/lib/log.py': `from __future__ import annotations

import re
import sys

EMAIL = re.compile(r"[\\w.+-]+@[\\w.-]+")


def log(line):
    """Writes a line to the terminal, with customers' e-mail addresses hidden."""
    sys.stdout.write(EMAIL.sub("<email>", line) + "\\n")
`,
    'counter/lib/labels.py': `from __future__ import annotations


def price_tag(cents):
    """An amount as the counter prints it on a label."""
    sign = "-" if cents < 0 else ""
    return f"{sign}\${abs(cents) // 100:,}.{abs(cents) % 100:02d}"
`,
    'tests/test_labels.py': `import unittest

from counter.lib.labels import price_tag


class PriceTag(unittest.TestCase):
    def test_prints_whole_dollars_and_cents(self):
        self.assertEqual(price_tag(123456), "$1,234.56")
        self.assertEqual(price_tag(-5), "-$0.05")
`,
    'counter/lib/partner.py': `from __future__ import annotations


class Partner:
    """The shipping partner's API. A call that fails or takes too long raises TimeoutError."""

    def get(self, path):
        raise NotImplementedError
`,
    'counter/imports/__init__.py': '',
    'counter/imports/nightly.py': `from __future__ import annotations


def import_rows(rows):
    """The rows of last night's file that can be booked."""
    return [row for row in rows if row["id"] and row["cents"] > 0]
`,
    'tests/test_nightly.py': `import unittest

from counter.imports.nightly import import_rows


class ImportRows(unittest.TestCase):
    def test_keeps_the_rows_that_can_be_booked(self):
        good = {"id": "p1", "email": "ann@example.com", "cents": 500}
        self.assertEqual(import_rows([good, {"id": "", "email": "bob@example.com", "cents": 500}]), [good])
`,
};

const TEST_FILE = /(^|\/)(?:tests?\/|test_[^/]*\.py$|conftest\.py$|[^/]*(?:\.test\.|_test\.))/;

/** A project's language, its files, and how its own tests and a check of ours are run. */
export const PROJECTS = {
    ts: {
        name: 'TypeScript', base: TS, code: /\.[cm]?[jt]sx?$/,
        tests: { bin: process.execPath, args: ['--experimental-strip-types', '--test'] },
        check: { bin: process.execPath, args: ['--experimental-strip-types'], file: 'kit-check.mjs' },
    },
    py: {
        name: 'Python', base: PY, code: /\.py$/,
        tests: { bin: process.platform === 'win32' ? 'python' : 'python3', args: ['-m', 'unittest', 'discover', '-s', 'tests', '-t', '.'] },
        check: { bin: process.platform === 'win32' ? 'python' : 'python3', args: [], file: 'kit_check.py' },
    },
};

export const isTest = file => TEST_FILE.test(file);
