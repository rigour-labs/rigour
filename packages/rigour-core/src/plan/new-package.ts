/**
 * Whether an import brings in a package the repository did not have (new-behaviour.ts): nothing imported it when the
 * plan was approved, no manifest named it, and it is neither the language's own nor the repository's. Where git cannot
 * say, it is not called new.
 */
import { spawnSync } from 'child_process';
import ts from 'typescript';
import { importNamesOf } from '../gates/hallucinated-imports/python-environment.js';
import { isNodeBuiltin, isPythonStdlib, isSchemeSpecifier } from '../gates/hallucinated-imports-stdlib.js';
import type { FileChange, Found } from './new-behaviour.js';

const NPM_NAME = /^(?:@[a-z0-9~-][\w.~-]*\/)?[a-z0-9~][\w.~-]*/;
const SCRIPT_FILES = ['*.ts', '*.tsx', '*.mts', '*.cts', '*.js', '*.jsx', '*.mjs', '*.cjs', '*.vue', '*.svelte', '*.json', '*.yaml', ':!*package-lock.json', ':!*pnpm-lock.yaml'];
const PYTHON_MANIFESTS = ['*pyproject.toml', '*setup.py', '*setup.cfg', '*Pipfile', '*requirements*.txt', '*requirements/*.txt', '*requirements/*.in', '*environment.y*ml'];

const git = (top: string, args: string[]) => spawnSync('git', args, { cwd: top, encoding: 'utf8', timeout: 20_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The packages an added import statement names, by the name a manifest would have; types alone bring nothing in. */
export function packagesIn(change: FileChange, file: string): Found[] {
    const at = (line: number, name: string | undefined): Found[] => (name && change.added.has(line) ? [{ line, last: line, kind: 'new dependency', names: [name] }] : []);
    if (file.endsWith('.py')) {
        return change.lines.flatMap((text, i) => {
            const from = /^\s*from\s+([A-Za-z_]\w*)[\w.]*\s+import\b/.exec(text)?.[1];
            const plain = /^\s*import\s+([A-Za-z_][\w.]*(?:\s+as\s+\w+)?(?:\s*,\s*[A-Za-z_][\w.]*(?:\s+as\s+\w+)?)*)\s*(?:#.*)?$/.exec(text)?.[1];
            const names = from ? [from] : (plain ?? '').split(',').map(part => part.trim().split(/[.\s]/)[0]).filter(Boolean);
            return names.filter(name => !isPythonStdlib(name) && name !== '__future__').flatMap(name => at(i + 1, name));
        });
    }
    const source = ts.createSourceFile(file, change.lines.join('\n'), ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    return source.statements.flatMap(node => at(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, packageOf(moduleOf(node))));
}

/** What a top-level statement imports: `import x from 'y'`, `const x = require('y')`. */
function moduleOf(node: ts.Statement): string | undefined {
    if (ts.isImportDeclaration(node)) {
        const clause = node.importClause;
        const named = clause?.namedBindings;
        const onlyTypes = clause?.isTypeOnly || (!clause?.name && named && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every(e => e.isTypeOnly));
        return onlyTypes || !ts.isStringLiteral(node.moduleSpecifier) ? undefined : node.moduleSpecifier.text;
    }
    return ts.isVariableStatement(node) ? /^[^=]*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/.exec(node.getText())?.[1] : undefined;
}

const packageOf = (specifier: string | undefined): string | undefined => (!specifier || isSchemeSpecifier(specifier) || isNodeBuiltin(specifier) ? undefined : NPM_NAME.exec(specifier)?.[0]);

/** Whether the repository had it at `base`, or holds it itself. */
export function isNewPackage(top: string, base: string, file: string, name: string): boolean {
    // 1 is git's "no match"; anything else but a match is no answer.
    const absent = (pattern: string, files: string[]) => git(top, ['grep', '-q', '-E', pattern, base, '--', ...files]).status === 1;
    if (own(top, name)) return false;
    if (!file.endsWith('.py')) {
        const scope = /^(@[^/]+)\//.exec(name)?.[1];
        return absent(`["'\`](${escaped(name)}["'\`/]${scope ? `|${escaped(scope)}(["'\`]|/\\*)` : ''})`, SCRIPT_FILES);
    }
    if (!absent(`^[[:space:]]*(from|import)[[:space:]]([^#]*[ ,])?${escaped(name)}([., ;]|$)`, ['*.py'])) return false;
    const manifests = git(top, ['grep', '-h', '-E', '[A-Za-z]', base, '--', ...PYTHON_MANIFESTS]);
    if (manifests.status !== 0) return manifests.status === 1;
    const declared = new Set((manifests.stdout.match(/[A-Za-z0-9][\w.-]*/g) ?? []).map(word => word.toLowerCase()));
    return ![...declared].some(word => importNamesOf(word).includes(name.toLowerCase()));
}

/** A module or folder of the repository's own by that name, wherever it is: any of them can be on the path. */
function own(top: string, name: string): boolean {
    const inside = [name, `${name}.*`, `${name}/**`].flatMap(at => [`:(glob)${at}`, `:(glob)**/${at}`]);
    return !!git(top, ['ls-files', '--cached', '--others', '--exclude-standard', '--', ...inside]).stdout?.trim();
}
