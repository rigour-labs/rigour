import { describe, expect, it } from 'vitest';
import { sameCode } from './same-code.js';

const FORMATTED: Array<[string, string, string, string]> = [
    ['quotes and semicolons', 'a.ts', "const a = 'x'\nconst b = 'it\\'s'\n", 'const a = "x";\nconst b = "it\'s";\n'],
    ['a trailing comma and a wrapped call', 'a.ts', 'call(one, two)', 'call(\n  one,\n  two,\n);'],
    ['arrow parentheses', 'a.js', 'rows.map(r => r.id)', 'rows.map((r) => r.id)'],
    ['JSX parentheses', 'a.tsx', 'return <A b="c" />;', 'return (\n    <A b="c" />\n);'],
    ['quotes around a key', 'a.ts', "const h = { 'accept': 1 }", 'const h = { accept: 1 };'],
    ['the order of imports', 'a.ts', "import { b, a } from 'x';\nimport c from 'c';\nrun();", "import c from 'c';\nimport { a, b } from 'x';\n\nrun();"],
    ['a comment', 'a.ts', '// old words\nrun(); /* why */', '/** New words. */\nrun();'],
    ['Windows line ends', 'a.go', 'x := 1\ny := 2\n', 'x := 1\r\ny := 2\r\n'],
    ['a quote inside a regular expression', 'a.ts', "const q = /['\"]/g\nconst a = 'x'", 'const q = /[\'"]/g;\nconst a = "x";'],
    ['black', 'a.py', "from a import c, b\nimport os\ndef f(x):\n  return g(x, 'y')  # note\n", 'import os\nfrom a import (\n    b,\n    c,\n)\n\n\ndef f(x):\n    return g(\n        x,\n        "y",\n    )\n'],
    ['gofmt', 'a.go', 'if x{\nreturn 1 }', 'if x {\n\treturn 1\n}'],
    ['a semicolon moved to the next line', 'a.ts', 'a();\n[1].map(b)', 'a()\n;[1].map(b)'],
    ['a comment after code', 'a.go', 'x := 1 // old', 'x := 1 // new'],
    ['the last semicolon of a block', 'a.css', 'a { color: red }', 'a { color: red; }'],
    ['a stylesheet', 'a.css', "a{color:red;background:url('x')}", 'a {\n  color: red;\n  background: url("x");\n}'],
    ['an unknown language', 'a.zig', 'a  b', 'a\nb'],
];
const CHANGED: Array<[string, string, string, string]> = [
    ['a number', 'a.ts', 'take(10000)', 'take(500)'],
    ['a string', 'a.ts', "log('a')", "log('b')"],
    ['a string that holds comment marks', 'a.ts', "get('http://a')", "get('http://b')"],
    ['an address in a Go raw string', 'a.go', 'u := `https://api.test/v1`', 'u := `https://api.prod/v2`'],
    ['a Go raw string that ends in a backslash', 'a.go', 'f(`\\`, 1) // x', 'f(`\\`, 2) // x'],
    ['an address in a text block', 'a.kt', 'val u = """\nhttps://a.test\n"""', 'val u = """\nhttps://b.test\n"""'],
    ['an address in a stylesheet', 'a.scss', 'a { background: url(https://x.test/1.png); }', 'a { background: url(https://x.test/2.png); }'],
    ['an address with no scheme in a stylesheet', 'a.scss', 'a { background: url(//x.test/1.png); }', 'a { background: url(//x.test/2.png); }'],
    ['an address in JSX text', 'a.tsx', '<p>See https://a.test/x</p>', '<p>See https://a.test/y</p>'],
    ['a for loop\'s parts', 'a.ts', 'for (;;) x()', 'for (; y;) x()'],
    ['an added argument', 'a.ts', 'f(a)', 'f(a, b)'],
    ['a Python block', 'a.py', 'if a:\n    b()\n    c()\n', 'if a:\n    b()\nc()\n'],
    ['a YAML level', 'a.yml', 'a:\n  b: 1\n  c: 2\n', 'a:\n  b: 1\nc: 2\n'],
    ['expansion in a shell', 'a.sh', "echo '$HOME'", 'echo "$HOME"'],
    ['another import', 'a.ts', "import a from 'a';", "import a from 'b';"],
    ['a semicolon that ends a call before a bracket', 'a.ts', 'a()\n(b())', 'a();\n(b())'],
    ['a SQL name for a string', 'a.sql', "SELECT 'name' FROM people", 'SELECT "name" FROM people'],
    ['a template string', 'a.ts', 'f(`a${b}`)', 'f(`a${c}`)'],
];

describe('sameCode', () => {
    it.each(FORMATTED)('is not told apart by %s', (_what, file, before, after) => expect(sameCode(file, before, after)).toBe(true));
    it.each(CHANGED)('sees %s change', (_what, file, before, after) => expect(sameCode(file, before, after)).toBe(false));
});
