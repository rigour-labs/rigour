/**
 * Which file of the repository a JavaScript import means: a relative path, a workspace package by its name
 * (`@acme/lib/logger`), or a tsconfig path alias (`@/lib/logger`). Read from the committed manifests alone, installed
 * packages or not; an import it cannot place is taken for someone else's package only when it is spelled like one.
 */
import fs from 'fs';
import path from 'path';
import { parseJsonc } from '../gates/hallucinated-imports/jsonc.js';

const SOURCE = /\.(?:d\.)?[cm]?[jt]sx?$/;
const MANIFEST = /(^|\/)package\.json$/;
const TS_CONFIG = /(^|\/)(?:tsconfig|tsconfig\.base|jsconfig)\.json$/;
/** `extends` chains are short; a loop ends here. */
const MAX_EXTENDS = 5;

interface Alias { prefix: string; wildcard: boolean; targets: string[] }

export class Modules {
    /** Every source file by its path without the extension, a folder's `index` under the folder too. */
    private readonly byStem = new Map<string, string>();
    /** Workspace packages: name to folder. */
    private readonly packages = new Map<string, string>();
    /** The path aliases a tsconfig in a folder gives the files under it. */
    private readonly aliases = new Map<string, Alias[]>();

    constructor(private readonly cwd: string, all: string[]) {
        for (const file of all) {
            if (SOURCE.test(file)) this.addSource(file);
            else if (MANIFEST.test(file)) this.addPackage(file);
        }
        for (const file of all.filter(f => TS_CONFIG.test(f)).sort()) {
            const folder = folderOf(file);
            const aliases = this.aliasesFrom(file, 0);
            if (aliases.length && !this.aliases.has(folder)) this.aliases.set(folder, aliases);
        }
    }

    /** The file `spec` means when imported from `from`; undefined when it is not one of the repository's. */
    resolve(from: string, spec: string): string | undefined {
        if (spec.startsWith('.')) return this.source(path.posix.join(folderOf(from), spec));
        return this.inWorkspace(spec) ?? this.throughAlias(from, spec);
    }

    /** The package an import means when it is not the repository's own: `@scope/name`, `name`, `node:fs`; undefined for an alias. */
    packageOf(from: string, spec: string): string | undefined {
        if (spec.startsWith('.') || this.aliasFor(from, spec) || this.workspaceOf(spec)) return undefined;
        return /^(@[a-z0-9][\w.-]*\/[\w.-]+|(?:node:)?[a-z][\w.-]*)/i.exec(spec)?.[1].replace(/^node:/, '');
    }

    private addSource(file: string): void {
        const stem = file.replace(SOURCE, '');
        const keep = (key: string) => { if (!this.byStem.has(key) || /\.tsx?$/.test(file)) this.byStem.set(key, file); };
        keep(stem);
        if (path.posix.basename(stem) === 'index' && !this.byStem.has(folderOf(file))) keep(folderOf(file));
    }

    private addPackage(manifest: string): void {
        const name = readJson(this.cwd, manifest)?.name;
        if (typeof name === 'string' && name) this.packages.set(name, folderOf(manifest));
    }

    private source(target: string): string | undefined {
        const plain = path.posix.normalize(target).replace(/\/$/, '');
        return this.byStem.get(plain) ?? this.byStem.get(plain.replace(SOURCE, ''));
    }

    private workspaceOf(spec: string): string | undefined {
        const name = spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');
        return this.packages.has(name) ? name : undefined;
    }

    private inWorkspace(spec: string): string | undefined {
        const name = this.workspaceOf(spec);
        if (!name) return undefined;
        const folder = this.packages.get(name)!;
        const rest = spec.slice(name.length + 1);
        const tries = rest ? [rest, `src/${rest}`] : ['index', 'src/index', 'src/main'];
        return tries.map(t => this.source(folder ? `${folder}/${t}` : t)).find(Boolean);
    }

    private aliasFor(from: string, spec: string): { alias: Alias; rest: string } | undefined {
        for (let folder = folderOf(from); ; folder = folderOf(folder)) {
            const alias = this.aliases.get(folder)?.find(a => (a.wildcard ? spec.startsWith(a.prefix) : spec === a.prefix));
            if (alias) return { alias, rest: spec.slice(alias.prefix.length) };
            if (!folder) return undefined;
        }
    }

    private throughAlias(from: string, spec: string): string | undefined {
        const found = this.aliasFor(from, spec);
        return found?.alias.targets.map(t => this.source(t.replace('*', found.rest))).find(Boolean);
    }

    /** The aliases of one tsconfig, its own or the ones it extends inside the repository; the longest prefix first. */
    private aliasesFrom(file: string, depth: number): Alias[] {
        const config = readJson(this.cwd, file);
        const options = config?.compilerOptions ?? {};
        if (!options.paths || typeof options.paths !== 'object') {
            const base = [config?.extends].flat().find((e): e is string => typeof e === 'string' && e.startsWith('.'));
            if (!base || depth >= MAX_EXTENDS) return [];
            const target = path.posix.join(folderOf(file), base);
            return this.aliasesFrom(target.endsWith('.json') ? target : `${target}.json`, depth + 1);
        }
        const base = path.posix.join(folderOf(file), typeof options.baseUrl === 'string' ? options.baseUrl : '.');
        return Object.entries(options.paths as Record<string, unknown>)
            // `*` alone takes every import, packages too: nothing can be told by it.
            .filter((entry): entry is [string, string[]] => Array.isArray(entry[1]) && entry[0] !== '*')
            .map(([key, targets]) => ({ prefix: key.replace(/\*.*$/, ''), wildcard: key.includes('*'), targets: targets.filter(t => typeof t === 'string').map(t => path.posix.join(base, t)) }))
            .sort((a, b) => b.prefix.length - a.prefix.length);
    }
}

function readJson(cwd: string, file: string): any {
    try {
        return parseJsonc(fs.readFileSync(path.join(cwd, file), 'utf8'));
    } catch {
        return undefined;
    }
}

/** The folder a file or folder is in, the repository's root as `''`. */
export function folderOf(file: string): string {
    const folder = path.posix.dirname(file);
    return folder === '.' ? '' : folder;
}
