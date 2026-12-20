/**
 * How a Python file's text is read for its imports: which lines are import statements (not prose in a docstring),
 * which sit in a `try:` (an optional dependency), and whether the repository holds a module of a given name.
 */
import fs from 'node:fs';
import path from 'path';

/** `import a`, `import a.b as c, d`: a whole import statement, not a sentence that starts with "import". */
export const IMPORT_STATEMENT = /^import\s+([\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*)\s*;?\s*(?:#.*)?$/;
/** Modules every Python environment that installs packages has. */
export const IMPLICIT = new Set(['pip', 'setuptools', 'pkg_resources', 'wheel', '_distutils_hack']);
/** Test runners a test file may import though only CI or tox installs them. */
export const TEST_ONLY = new Set(['pytest', '_pytest', 'py']);

export function isPythonTestFile(file: string): boolean {
    return /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/.test(file) || /(^|\/)tests?\//.test(file);
}

/** Lines inside a triple-quoted string (a docstring), where `import x` is prose. */
export function tripleQuotedLines(lines: string[]): Set<number> {
    const inside = new Set<number>();
    let open: string | undefined;
    lines.forEach((line, i) => {
        const startsInside = open !== undefined;
        for (const m of line.matchAll(/"""|'''/g)) {
            if (open === undefined) open = m[0];
            else if (m[0] === open) open = undefined;
        }
        if (startsInside) inside.add(i);
    });
    return inside;
}

/** Whether line `i` sits in the body of a `try:` (an optional import, with an `except ImportError` after it). */
export function insideTry(lines: string[], i: number): boolean {
    const indent = (line: string) => line.length - line.trimStart().length;
    const own = indent(lines[i]);
    if (own === 0) return false;
    for (let j = i - 1; j >= 0; j--) {
        const text = lines[j];
        if (!text.trim() || text.trim().startsWith('#')) continue;
        if (indent(text) < own) return /^\s*try\s*:/.test(text) || (indent(text) > 0 && insideTry(lines, j));
    }
    return false;
}

/**
 * Whether the repository has a module or package of that name anywhere: `name.py`, `name/` with Python files, or a
 * compiled or stub module (`name.pyx`, `name.pyi`, `name*.so`) beside the file or in a source root. Scripts and test
 * runners put their own folder on the path, so any folder can hold it.
 */
export function namedLocally(topLevel: string, file: string, cwd: string, projectFiles: Set<string>, roots: string[]): boolean {
    for (const f of projectFiles) {
        if (!f.endsWith('.py')) continue;
        if (f === `${topLevel}.py` || f.endsWith(`/${topLevel}.py`) || f.startsWith(`${topLevel}/`) || f.includes(`/${topLevel}/`)) return true;
    }
    const dirs = new Set(['', ...roots]);
    for (let dir = path.posix.dirname(file); dir !== '.' && dir !== '/'; dir = path.posix.dirname(dir)) dirs.add(dir);
    for (const dir of dirs) {
        const base = path.join(cwd, dir);
        for (const ext of ['.pyx', '.pyi', '.pxd']) if (fs.existsSync(path.join(base, topLevel + ext))) return true;
        try {
            if (fs.readdirSync(base).some(entry => entry.startsWith(`${topLevel}.`) && /\.(so|pyd)$/.test(entry))) return true;
        } catch { /* no such folder */ }
    }
    return false;
}
