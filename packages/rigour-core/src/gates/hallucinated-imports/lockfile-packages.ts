/**
 * The packages a project's lockfile installs, by name, for when node_modules is absent (an enforcing review installs
 * nothing from the pull request). What node_modules would have held, a lockfile lists: a package imported without
 * being declared, but installed as another's dependency, is then not reported as missing because nothing was
 * installed. Only the names are read; nothing in the lockfile runs. npm (package-lock.json, npm-shrinkwrap.json,
 * v1 to v3), pnpm (pnpm-lock.yaml, v5 to v9) and yarn (yarn.lock, classic and berry).
 */
import fs from 'fs';
import path from 'path';
import yaml from 'yaml';

/** Every package name the lockfiles at `cwd` name; empty when there is none, or none can be read. */
export function lockedPackages(cwd: string): Set<string> {
    const names = new Set<string>();
    for (const file of ['package-lock.json', 'npm-shrinkwrap.json']) npmLock(read(cwd, file), names);
    pnpmLock(read(cwd, 'pnpm-lock.yaml'), names);
    yarnLock(read(cwd, 'yarn.lock'), names);
    return names;
}

function read(cwd: string, file: string): string | undefined {
    try {
        return fs.readFileSync(path.join(cwd, file), 'utf8');
    } catch {
        return undefined;
    }
}

/** v2/v3 `packages` keys (`node_modules/a/node_modules/@s/b`: the last segment), and v1's nested `dependencies`. */
function npmLock(text: string | undefined, names: Set<string>): void {
    if (!text) return;
    let lock: any;
    try { lock = JSON.parse(text); } catch { return; }
    for (const key of Object.keys(lock?.packages ?? {})) {
        const at = key.lastIndexOf('node_modules/');
        if (at >= 0) names.add(key.slice(at + 'node_modules/'.length));
    }
    const walk = (deps: unknown) => {
        if (!deps || typeof deps !== 'object') return;
        for (const [name, entry] of Object.entries(deps as Record<string, any>)) {
            names.add(name);
            walk(entry?.dependencies);
        }
    };
    walk(lock?.dependencies);
}

/** `packages` and `snapshots` keys (`/a@1.0.0`, `@s/b@1.0.0(peer@2)`, v5's `/a/1.0.0`), and each importer's dependencies. */
function pnpmLock(text: string | undefined, names: Set<string>): void {
    if (!text) return;
    let lock: any;
    try { lock = yaml.parse(text); } catch { return; }
    for (const key of [...Object.keys(lock?.packages ?? {}), ...Object.keys(lock?.snapshots ?? {})]) {
        const name = pnpmName(key);
        if (name) names.add(name);
    }
    const importers = lock?.importers ?? { '.': lock };
    for (const importer of Object.values<any>(importers)) {
        for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
            for (const name of Object.keys(importer?.[field] ?? {})) names.add(name);
        }
    }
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
