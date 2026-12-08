/**
 * The packages a project's lockfile installs, by name, for when node_modules is absent (an enforcing review installs
 * nothing from the pull request). What node_modules would have held, a lockfile lists: a package imported without
 * being declared, but installed as another's dependency, is then not reported as missing because nothing was
 * installed. Only the names are read; nothing in the lockfile runs. npm (package-lock.json, npm-shrinkwrap.json,
 * v1 to v3), pnpm (pnpm-lock.yaml, v5 to v9) and yarn (yarn.lock, classic and berry).
 */
import type { RepoReader } from './repo-reader.js';

/** Past this a lockfile is not read: unreadable, so nothing counts as installed (more findings, never fewer). */
export const MAX_LOCKFILE_BYTES = 50 * 1024 * 1024;
/** npm v1 nests `dependencies`; past this depth a lockfile is not a real one. */
const MAX_NPM_DEPTH = 64;

/**
 * Every package name the lockfiles `read` gives name; empty when there is none, or none can be read. An independent
 * review reads them at the base commit (repo-reader.ts): a package only the pull request's lockfile names is not
 * installed as far as the review is concerned, unless the pull request declares it in package.json.
 */
export function lockedPackages(read: RepoReader): Set<string> {
    const names = new Set<string>();
    for (const file of ['package-lock.json', 'npm-shrinkwrap.json']) npmLock(read(file), names);
    pnpmLock(read('pnpm-lock.yaml'), names);
    yarnLock(read('yarn.lock'), names);
    return names;
}

/**
 * v2/v3 `packages` keys (`node_modules/a/node_modules/@s/b`: the last segment); v1's nested `dependencies` only in a v1
 * lockfile (or one with no `packages`): npm ci ignores that section in v2/v3, so a name added there installs nothing.
 */
function npmLock(text: string | undefined, names: Set<string>): void {
    if (!text) return;
    let lock: any;
    try { lock = JSON.parse(text); } catch { return; }
    for (const key of Object.keys(lock?.packages ?? {})) {
        const at = key.lastIndexOf('node_modules/');
        if (at >= 0) names.add(key.slice(at + 'node_modules/'.length));
    }
    if (lock?.lockfileVersion !== 1 && lock?.packages) return;
    // Iteratively, with a depth cap: a lockfile nested past it is not read further, never a crash.
    const pending: Array<{ deps: unknown; depth: number }> = [{ deps: lock?.dependencies, depth: 0 }];
    while (pending.length) {
        const { deps, depth } = pending.pop()!;
        if (!deps || typeof deps !== 'object' || depth > MAX_NPM_DEPTH) continue;
        for (const [name, entry] of Object.entries(deps as Record<string, any>)) {
            names.add(name);
            pending.push({ deps: entry?.dependencies, depth: depth + 1 });
        }
    }
}

/** The block mappings that name packages, and where their names sit: top-level sections, and an importer's. */
const PNPM_SECTIONS = new Set(['packages', 'snapshots']);
const PNPM_DEPENDENCIES = new Set(['dependencies', 'devDependencies', 'optionalDependencies']);
const KEY = /^( *)(['"]?)(.+?)\2:(?:\s|$)/;

/**
 * `packages` and `snapshots` keys (`/a@1.0.0`, `@s/b@1.0.0(peer@2)`, v5's `/a/1.0.0`), each importer's dependencies,
 * and v5's top-level dependencies. Read line by line, by indentation, as pnpm writes it: a YAML parser takes seconds
 * on a large lockfile (its duplicate-key check alone is quadratic), and only the keys are needed.
 */
function pnpmLock(text: string | undefined, names: Set<string>): void {
    if (!text) return;
    const lines = text.split('\n');
    // A value that spans lines (a quoted or flow value left open, a block scalar) could hold text that reads as a key:
    // such a lockfile is not read (nothing installed: more findings, never fewer). pnpm writes every value on one line.
    if (lines.some(line => !closesOnItsLine(line))) return;
    const found = new Set<string>();
    let top = '';
    let parent = '';
    for (const line of lines) {
        const key = KEY.exec(line);
        if (!key || line.trimStart().startsWith('#') || line.trimStart().startsWith('- ')) continue;
        const [, indent, , name] = key;
        if (indent.length === 0) { top = name; parent = ''; continue; }
        if (top === 'importers') {
            if (indent.length === 4) parent = name;
            else if (indent.length === 6 && PNPM_DEPENDENCIES.has(parent)) found.add(name);
        } else if (indent.length === 2 && PNPM_SECTIONS.has(top)) {
            const pkg = pnpmName(name);
            if (pkg) found.add(pkg);
        } else if (indent.length === 2 && PNPM_DEPENDENCIES.has(top)) {
            found.add(name);
        }
    }
    for (const name of found) names.add(name);
}

/**
 * Whether every quoted scalar and flow collection a line opens closes on that line, and it opens no block scalar
 * (`|`, `>`). A quote counts only where a scalar can start (after indentation, `: `, `- `, `[`, `{` or `,`), so an
 * apostrophe inside a plain value is text; a comment ends the line.
 */
function closesOnItsLine(line: string): boolean {
    let depth = 0;
    let atStart = true;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === '"' || c === "'") {
            if (!atStart) continue;
            const end = closingQuote(line, i);
            if (end < 0) return false;
            i = end;
            atStart = false;
        } else if (c === '#' && (i === 0 || line[i - 1] === ' ')) {
            break;
        } else if (c === '{' || c === '[') {
            depth++;
            atStart = true;
        } else if (c === '}' || c === ']') {
            depth--;
            atStart = false;
        } else if (c === ',' || (c === ':' && line[i + 1] === ' ') || (c === '-' && line[i + 1] === ' ' && atStart)) {
            atStart = true;
        } else if ((c === '|' || c === '>') && atStart && /^[|>][-+0-9]*\s*(#.*)?$/.test(line.slice(i))) {
            return false;
        } else if (c !== ' ') {
            atStart = false;
        }
    }
    return depth === 0;
}

/** Where the quote opened at `start` closes on the line, or -1: `\"` escapes in double quotes, `''` in single. */
function closingQuote(line: string, start: number): number {
    const quote = line[start];
    for (let i = start + 1; i < line.length; i++) {
        if (quote === '"' && line[i] === '\\') { i++; continue; }
        if (line[i] !== quote) continue;
        if (quote === "'" && line[i + 1] === "'") { i++; continue; }
        return i;
    }
    return -1;
}

function pnpmName(key: string): string | undefined {
    const bare = key.replace(/^\//, '').replace(/\(.*$/, '');
    const at = bare.indexOf('@', 1);
    if (at > 0) return bare.slice(0, at);
    // v5: `/a/1.0.0` or `/@s/b/1.0.0`
    const parts = bare.split('/');
    return parts.length > 1 ? parts.slice(0, -1).join('/') : undefined;
}

/** Each top-level entry's specifiers: `"a@^1", "@s/b@npm:^2":`; berry's `__metadata` is not a package. */
function yarnLock(text: string | undefined, names: Set<string>): void {
    if (!text) return;
    for (const line of text.split('\n')) {
        if (!line || /^[\s#]/.test(line) || !line.trimEnd().endsWith(':')) continue;
        for (const spec of line.trimEnd().slice(0, -1).split(/,\s*/)) {
            const unquoted = spec.trim().replace(/^"|"$/g, '');
            const at = unquoted.indexOf('@', 1);
            if (at > 0) names.add(unquoted.slice(0, at));
        }
    }
}
