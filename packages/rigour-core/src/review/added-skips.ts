/**
 * Tests a change turns off where the JS/TS definition comparison cannot see it: a skip added in a Python test file
 * (`@pytest.mark.skipif(...)`, `pytestmark = ...`, `pytest.skip(...)`, `pytest.importorskip(...)`,
 * `self.skipTest(...)`), and a test run narrowed or made unable to fail in CI or test-runner config (skip-context.ts).
 * Only added lines count: a skip that was already there is the base's, not the change's. A skip that applies only on
 * some platforms, Python versions or installs, and one the change moved (the same line removed elsewhere), is a note.
 */
import { addedLines, removedByFile } from '../utils/diff.js';
import { configSkip, isTestConfig } from './skip-context.js';
import { isTestFile } from './test-files.js';
import type { TestChange } from './verification-integrity.js';

const PYTHON_TEST = /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/;

const PYTHON_SKIP = new RegExp([
    /^\s*@(?:pytest\.mark\.(?:skip|skipif|xfail)|unittest\.(?:skip|skipIf|skipUnless|expectedFailure))\b/.source,
    /\bpytest\.(?:skip|xfail|importorskip)\s*\(/.source,
    /\bself\.skipTest\s*\(/.source,
    /\bcollect_ignore(?:_glob)?\b/.source,
    /^\s*pytestmark\s*=.*\bmark\.(?:skip|skipif|xfail)\b/.source,
].join('|'));
/** `@mark.skip` after `from pytest import mark`, and an entry of a `pytestmark = [...]` list. */
const BARE_MARK = /^\s*@mark\.(?:skip|skipif|xfail)\b/;
const LIST_MARK = /^\s*(?:pytest\.)?mark\.(?:skip|skipif|xfail)\b/;
/** A condition that holds only on some platforms, Python versions or installs. */
const CONDITION = /\bsys\.platform\b|\bplatform\.(?:system|machine|python_implementation)\b|\bsys\.version_info\b|\bos\.name\b|\bimportorskip\b|\bwin32\b|\bdarwin\b|\bIS_(?:WINDOWS|MAC|LINUX)\b/i;
/** How far a skip call's arguments are read for its condition. */
const CALL_LINES = 12;

/** The skips this diff adds, as test changes; `eligible` keeps only the files the review covers, `read` gives a file as the change leaves it. */
export function addedSkips(diff: string, eligible: (files: string[]) => string[], read: (file: string) => string | undefined = () => undefined): TestChange[] {
    const texts = new Map<string, string[] | undefined>();
    const linesOf = (file: string) => {
        if (!texts.has(file)) texts.set(file, read(file)?.split('\n'));
        return texts.get(file);
    };
    // Each removed line pairs with one added line at most: one skip moved, the others new.
    const removed = new Map<string, number>();
    for (const text of Object.values(removedByFile(diff)).flat().flatMap(block => block.text.map(line => line.trim()))) removed.set(text, (removed.get(text) ?? 0) + 1);
    const moved = (text: string) => {
        const left = removed.get(text) ?? 0;
        if (left > 0) removed.set(text, left - 1);
        return left > 0;
    };
    const found: Array<{ file: string; line: number; text: string; note?: string; setting?: boolean }> = [];
    for (const added of addedLines(diff)) {
        const head = linesOf(added.file);
        // The file as the change leaves it gives each line its context; without it, the added line alone.
        const lines = head?.[added.line - 1] === added.text ? head : undefined;
        const at = lines ? added.line - 1 : 0;
        const context = lines ?? [added.text];
        if (isPythonTest(added.file)) {
            if (!pythonSkip(context, at)) continue;
            const note = moved(added.text.trim()) ? 'moved' : CONDITION.test(skipCall(context, at)) ? 'conditional' : undefined;
            found.push({ ...added, ...(note ? { note } : {}) });
        } else if (isTestConfig(added.file) && configSkip(added.file, context, at)) {
            found.push({ ...added, setting: true });
        }
    }
    const covered = new Set(eligible([...new Set(found.map(added => added.file))]));
    return found.filter(added => covered.has(added.file)).map(added => ({
        change: 'skipped',
        kind: added.setting ? 'setting' : 'test',
        ...(added.note ? { note: added.note as TestChange['note'] } : {}),
        after: { file: added.file, line: added.line, declaration: added.text.trim().slice(0, 160), group: '[]' },
    }));
}

/**
 * The skip call's own text, from its name to its closing parenthesis (brackets inside strings not counted): never the
 * next test's, nor a later decorator's. A mark with no call (`@pytest.mark.skip`) is its line alone.
 */
function skipCall(lines: string[], index: number): string {
    const line = lines[index];
    const name = /\b(?:mark\.(?:skip|skipif|xfail)|skip(?:If|Unless)?|skipTest|xfail|importorskip)\b/.exec(line);
    if (!name || !/^\s*\(/.test(line.slice(name.index + name[0].length))) return line;
    const text = lines.slice(index, index + CALL_LINES).join('\n');
    let depth = 0;
    let quote = '';
    for (let i = line.indexOf('(', name.index); i < text.length; i++) {
        const c = text[i];
        if (quote) {
            if (c === '\\') i++;
            else if (c === quote) quote = '';
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '(') depth++;
        else if (c === ')' && --depth === 0) return text.slice(0, i + 1);
    }
    return text;
}

function isPythonTest(file: string): boolean {
    return file.endsWith('.py') && (PYTHON_TEST.test(file) || isTestFile(file));
}

/** A skip on this line of a Python test file. */
function pythonSkip(lines: string[], index: number): boolean {
    const line = lines[index];
    if (line.trimStart().startsWith('#')) return false;
    if (PYTHON_SKIP.test(line)) return true;
    const text = lines.join('\n');
    if (BARE_MARK.test(line)) return /^\s*from\s+pytest\s+import\s+[^\n]*\bmark\b/m.test(text) || lines.length === 1;
    return LIST_MARK.test(line) && insidePytestmark(lines, index);
}

/** Whether a line is an entry of a `pytestmark = [` list. */
function insidePytestmark(lines: string[], index: number): boolean {
    for (let i = index - 1; i >= 0; i--) {
        if (/^\s*pytestmark\s*=\s*\[/.test(lines[i])) return true;
        if (/^\S/.test(lines[i]) || /^\s*\]/.test(lines[i])) return false;
    }
    return false;
}
