/**
 * The names a line shares with whatever is on the other end of it: an event key, a topic, a route, a table or a column, a
 * flag, a cookie. A change reaches another repository through nothing else, so they are what is followed there
 * (across.ts). They are read by their shape and by where they stand, with no knowledge of the product and no model.
 *
 * A name is `sure` where only a contract puts it: in quotes, in SQL, a key of a data file, a snake_case key or property in
 * a language that writes its own names in camelCase. A field of a class in a language that writes everything in snake_case
 * may be one too, so it is kept as not sure, and counts only when the other end is.
 */
import path from 'path';
import { isSecretKeyName } from '../gates/secret-values.js';
import { isTestFile } from '../review/test-files.js';
import { isSecretFile } from '../utils/secret-files.js';
import { saysSomething } from './common-words.js';

export interface NameOnLine {
    name: string;
    sure: boolean;
    /** How SQL names it: a table (or a view), or a column, which says nothing without its table. */
    as?: 'table' | 'column';
}

/** Languages whose own names are camelCase: a snake_case key or property there came from somewhere else. */
const CAMEL = new Set(['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts', 'vue', 'svelte', 'gs']);
/** Languages whose own names are snake_case: only what is in quotes says more. */
const SNAKE = new Set(['py', 'rs', 'rb', 'php', 'ex', 'exs']);
/** Files that are mostly a page. */
const PAGE = new Set(['jsx', 'tsx', 'vue', 'svelte', 'html', 'ejs', 'erb', 'liquid']);
const QUOTED_ONLY = new Set(['go', 'java', 'kt', 'kts', 'scala', 'cs', 'swift', 'dart', 'ejs', 'erb', 'html', 'liquid']);
/** Files that are nothing but names and values. */
const DATA = new Set(['json', 'yaml', 'yml', 'toml', 'avsc', 'graphql', 'gql', 'proto', 'prisma', 'sql', 'lkml']);
/** A field a class declares, where a class can be what is sent: a Python annotation (never an argument's), a Rust `pub`. */
const FIELD: Record<string, RegExp> = {
    py: /^\s+([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\s*:\s*[^,]*[^,:\s]\s*$/,
    rs: /^\s*pub(?:\([a-z]+\))?\s+([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\s*:/,
};
const HASH_COMMENTS = new Set(['py', 'rb', 'ex', 'exs', 'yaml', 'yml', 'toml', 'graphql', 'gql', 'lkml']);

/** The endings read, for git's own search to leave the rest out. */
export const NAME_FILES = [...CAMEL, ...SNAKE, ...QUOTED_ONLY, ...DATA];

/** Files whose names are the tools' or the translators', never a contract with another repository. */
const NOT_CONTRACTS = /(^|\/)\.[^/]+\.(json|ya?ml|toml)$|(^|\/)(node_modules|vendor|third_party|dist|build|\.github|\.circleci|\.buildkite|gocd|jenkins|\.vscode|\.storybook|locales?|i18n|translations|__snapshots__|__fixtures__|fixtures|testdata|mocks)\/|(^|\/)(package(-lock)?|tsconfig[^/]*|composer|components|project|nx|turbo|lerna|renovate|biome|\.[^/]*rc)\.json$|(^|\/)(Cargo|pyproject|Pipfile|poetry)\.toml$|(^|\/)(pnpm-(lock|workspace)|\.pre-commit-config|mkdocs|docker-compose[^/]*|codecov|\.gitlab-ci|rigour)\.ya?ml$|\.(config|stories|snap|min)\.[a-z]+$|\.lock$|(^|\/)(eslint|webpack|vite|jest|babel|rollup)[^/]*\.[cm]?[jt]s$/i;

function extensionOf(file: string): string {
    return path.extname(file).slice(1).toLowerCase();
}

/** Data files that keep secrets, by a name isSecretFile() does not know: their values are nobody's names. */
const SECRET_DATA = /(^|\/)[^/]*(?:secret|credential|password)[^/]*\.(?:json|ya?ml|toml)$/i;

/** Whether a file's names are read at all. */
export function readsNames(file: string): boolean {
    return NAME_FILES.includes(extensionOf(file)) && !NOT_CONTRACTS.test(file) && !SECRET_DATA.test(file) && !isSecretFile(file);
}

/** What a secret is kept under besides the keys isSecretKeyName() knows. */
const SECRET_WORD = /(?:^|[^A-Za-z])(?:tokens?|passphrase|passcode|credentials?|identified\s+by)(?![A-Za-z])|[a-z](?:Token|Passphrase|Passcode|Credentials?)(?![a-z])/i;

/**
 * Whether what follows `before` on a line may be a secret's value. A passphrase has the shape of a name, and a name is
 * looked for on GitHub, so text in quotes after such a key is never read as one.
 */
const keepsSecret = (before: string): boolean => isSecretKeyName(before) || SECRET_WORD.test(before);

/** Whether a line ends at a secret's key, its value on the next one. */
export const opensSecret = (line: string): boolean => /[:=(,|?[{]\s*$/.test(line) && keepsSecret(line);

/** A name two sides could agree on by nothing but its letters: made of more than one word, and no longer than one is. */
const COMPOUND = /^[$@]?[A-Za-z][A-Za-z0-9]*(?:[_\-.:/][$A-Za-z{][A-Za-z0-9{}]*)+$/;
const HUMP = /^[$@]?[a-z]+[a-z0-9]*[A-Z][A-Za-z0-9]*$/;
const ROUTE = /^\/[A-Za-z][A-Za-z0-9_\-/{}:.]*[A-Za-z0-9}/]$/;
/** Shapes that look compound and are a file, a type of content, a locale, a style, a language tag or a package. */
const NOT_A_NAME = /\.(?:[cm]?[jt]sx?|json|ya?ml|toml|py|rs|go|rb|java|md|txt|html?|css|scss|svg|png|jpe?g|gif|ico|woff2?|lock|sql|sh|com|org|io|net|dev|ai|app|local|internal)$|^(?:application|text|image|audio|video|font|multipart)\/|^[a-z]{2}[-_][A-Z]{2}$|^(?:aria|data|webkit|moz|x)-|^utf-?\d|^iso-|^(?:node|npm|file|https?|git|ssh|data|blob|mailto|tel|urn|chrome):|^\.{0,2}\/|^@[a-z]|^(?:pg|sqlite|information)_|\$\{|^(?:(?:screaming[-_])?(?:kebab|snake)[-_]case|(?:camel|pascal)Case)$/i;

/** A stretch no one types: a key, a hash, compressed data. */
const ENCODED = /(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Z])[A-Za-z0-9]{20,}/;

function looksShared(text: string): boolean {
    if (text.length < 5 || text.length > 90 || ENCODED.test(text) || !saysSomething(text)) return false;
    if (ROUTE.test(text)) return text.length > 6 && !/\.[a-z]{2,5}$/.test(text);
    return (COMPOUND.test(text) || HUMP.test(text)) && !NOT_A_NAME.test(text);
}

const IMPORT_LINE = /^\s*(?:import\b|export\s.*\bfrom\b|from\s+\S+\s+import\b|use\s|mod\s|package\s|#include|@import|\}\s*from\b)|\brequire(?:_relative|\.resolve)?\s*\(|\bimport\s*\(/;
/** Words of a style or a page, where every value is a compound of its own. */
const STYLE_LINE = /\b(?:class|className|classNames|cx|cn|clsx|style|styles|css|data-testid|testId|icon|slot|variant)\b\s*[=:(]/;
const SQL_WORDS = /\b(?:SELECT|FROM|JOIN|INSERT\s+INTO|UPDATE|MERGE\s+INTO|CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|INDEX)|ALTER\s+TABLE|(?:ADD|DROP|RENAME)\s+COLUMN|WHERE|GROUP\s+BY|ORDER\s+BY|PARTITION\s+BY)\b/;
const SNAKE_WORD = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g;
/** What follows one of these in SQL is a table: `FROM a.b`, `INSERT INTO b`, `CREATE TABLE IF NOT EXISTS b`. */
const TABLES = /\b(?:FROM|JOIN|INTO|UPDATE|TABLE|VIEW|REFERENCES)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:ONLY\s+)?["`]?([\w."`]+)/gi;
/** An import of Go's block form, a quoted path alone on its line: an argument or an element there has a comma. */
const GO_IMPORT = /^\s*(?:[\w.]+\s+)?"[^"]*"\s*(?:\/\/.*)?$/;
/** A value that names something outside its file, in a data file that quotes nothing. */
const NAMED_VALUE = /^(\s*)(?:-\s+)?(?:name|topic|table|alias|identifier|queue|stream|event)\s*:\s*([\w./:-]+)\s*$/;
/** A dbt model of the same project, or the project's own word for a source: never a name another repository has. */
const OWN_MODEL = /\b(?:ref|source)\(\s*$/;
/** How deep the `name:` of a model or a source stands; under it they are its columns. */
const TOP_INDENT = 4;
const LITERAL = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`/y;

/** Every shared-looking name on one line of `file`, each once, the sure ones first where a name is there twice. */
export function namesOnLine(file: string, line: string): NameOnLine[] {
    const ext = extensionOf(file);
    if (line.length > 2000 || IMPORT_LINE.test(line) || (ext === 'go' && GO_IMPORT.test(line))) return [];
    const { code, literals } = split(line, ext);
    if (!code.trim() && literals.length === 0) return [];
    const found = new Map<string, NameOnLine>();
    const add = (name: string, sure: boolean, as?: NameOnLine['as']) => {
        if (!looksShared(name)) return;
        const known = found.get(name);
        // Said another way on the same line, it is more than a column.
        const both = known ? (known.as === as ? as : [known.as, as].find(a => a !== 'column')) : as;
        found.set(name, { name, sure: sure || known?.sure === true, ...(both ? { as: both } : {}) });
    };
    const addSql = (text: string) => {
        const tables = new Set([...text.matchAll(TABLES)].flatMap(m => m[1].match(SNAKE_WORD) ?? []));
        for (const m of text.matchAll(SNAKE_WORD)) {
            // A function is the database's own; a table may have its columns in brackets after it.
            if (tables.has(m[0])) add(m[0], true, 'table');
            else if (!/^\s*\(/.test(text.slice(m.index + m[0].length))) add(m[0], true, 'column');
        }
    };
    const looker = ext === 'lkml' ? /^\s*(sql\w*)\s*:(.*)$/.exec(code) : undefined;
    const sql = ext === 'sql' || SQL_WORDS.test(line);
    const style = STYLE_LINE.test(code);
    for (const literal of literals) {
        // In a component's file or a style, words joined by hyphens are the page's own: a class, a value, an icon.
        if (!((style || PAGE.has(ext)) && /^[a-z0-9:-]+$/.test(literal))) add(literal, true);
        if (sql && /\s/.test(literal)) addSql(literal);
    }
    if (looker) for (const word of looker[2].match(SNAKE_WORD) ?? []) add(word, true, looker[1] === 'sql_table_name' ? 'table' : 'column');
    else if (sql) addSql(code);
    else if (ext === 'proto') for (const word of code.match(SNAKE_WORD) ?? []) add(word, true);
    if (CAMEL.has(ext)) {
        // Not a method: `client.get_wrap_id()` is a library's.
        for (const m of code.matchAll(/(?:\.|\b)([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b(?!\s*(?:\?\.)?\(|\??\s*:\s*\()/g)) add(m[1], true);
        for (const m of code.matchAll(/\bprocess\.env\.([A-Z][A-Z0-9_]+)\b/g)) add(m[1], true);
    } else if (DATA.has(ext) && ext !== 'sql' && ext !== 'lkml') {
        for (const m of code.matchAll(/^\s*(?:-\s+)?([A-Za-z$][\w$.-]*)\s*[:=]/g)) add(m[1], true);
        const named = /^ya?ml$/.test(ext) ? NAMED_VALUE.exec(code) : undefined;
        if (named) add(named[2], true, named[1].length > TOP_INDENT ? 'column' : undefined);
    } else {
        const field = FIELD[ext]?.exec(code);
        if (field) add(field[1], false);
    }
    return [...found.values()];
}

/** The methods a line of JavaScript calls: a name called anywhere in a change is a library's or the code's own, however else it is written. */
export const methodsOn = (file: string, line: string): string[] => !CAMEL.has(extensionOf(file)) ? [] : [...line.matchAll(/\.([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\s*(?:\?\.)?\(/g)].map(m => m[1]);

/** A line as its code, each literal blanked, and its literals' contents; what follows a comment's start is neither. */
function split(line: string, ext: string): { code: string; literals: string[] } {
    const trimmed = line.trimStart();
    if (/^(?:\/\/|\/\*|\*|<!--)/.test(trimmed) || (ext === 'sql' && trimmed.startsWith('--')) || (HASH_COMMENTS.has(ext) && trimmed.startsWith('#'))) return { code: '', literals: [] };
    const literals: string[] = [];
    let code = '';
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if ((HASH_COMMENTS.has(ext) && c === '#' && /\s/.test(line[i - 1] ?? ' ')) || (c === '/' && line[i + 1] === '/' && line[i - 1] !== ':') || (ext === 'sql' && c === '-' && line[i + 1] === '-')) break;
        if (c === '"' || c === "'" || c === '`') {
            LITERAL.lastIndex = i;
            const m = LITERAL.exec(line);
            if (m) {
                if (!keepsSecret(line.slice(0, i)) && !(ext === 'sql' && OWN_MODEL.test(line.slice(0, i)))) literals.push(m[1] ?? m[2] ?? m[3] ?? '');
                code += '""';
                i += m[0].length - 1;
                continue;
            }
        }
        code += c;
    }
    return { code, literals };
}

/** The names a line of a migration takes away or renames although the line itself is new, e.g. `DROP COLUMN old_name`. */
export function namesDropped(line: string): Array<{ name: string; to?: string; as?: NameOnLine['as'] }> {
    const dropped: Array<{ name: string; to?: string; as?: NameOnLine['as'] }> = [];
    for (const m of line.matchAll(/\bDROP\s+(COLUMN|TABLE)\s+(?:IF\s+EXISTS\s+)?["'`]?([\w.]+)/gi)) dropped.push({ name: m[2], as: m[1].toLowerCase() as NameOnLine['as'] });
    for (const m of line.matchAll(/\bRENAME\s+(COLUMN\s+)?["'`]?(\w+)["'`]?\s+TO\s+["'`]?(\w+)/gi)) dropped.push({ name: m[2], to: m[3], ...(m[1] ? { as: 'column' } : {}) });
    for (const m of line.matchAll(/\b(?:drop_column|dropColumn|removeColumn|remove_column)\s*\((?:[^)]*,)?\s*["'`:](\w+)/g)) dropped.push({ name: m[1], as: 'column' });
    for (const m of line.matchAll(/\b(?:rename_column|renameColumn)\s*\((?:[^)]*,)?\s*["'`:](\w+)["'`]?\s*,\s*["'`:](\w+)/g)) dropped.push({ name: m[1], to: m[2], as: 'column' });
    return dropped.filter(d => looksShared(d.name));
}

/** A migration: what a name was, once it has run, never that it is still used. */
export const isMigration = (file: string): boolean => /(^|\/)(?:[^/]*migrations?|migrate|alembic)\//i.test(file);

/** Where code only tries things out: a test, an example, a demo. What is named there is no end of a contract. */
export function isTrial(file: string): boolean {
    return isTestFile(file) || /(^|\/)(testutils?|testing|test-utils|test_support|examples?|demos?|samples?|benchmarks?|benches|storybook|[\w-]+-tests?|dev-packages)\/|(^|\/)tests?\.rs$|\.(?:example|sample|test)\.[a-z]+$/i.test(file);
}
