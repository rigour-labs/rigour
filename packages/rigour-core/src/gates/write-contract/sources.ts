/**
 * The files one run of the check may read beside the ones it judges, shared by every write in the run: syntax trees
 * from the process-wide file cache, and the repository's import graph, built once and only when a write's rows come
 * from a caller. Call sites are looked for only in the files that import the module (reverse imports), never in
 * every file. A run parses at most `RUN_BUDGET` files for the flow; past it, a write is not judged (limit).
 */
import path from 'path';
import ts from 'typescript';
import { fileSource, fileSpecifiers, fileText } from './file-cache.js';
import { Resolver } from './resolver.js';
import { LimitReached } from './shape.js';

const RUN_BUDGET = 1000;

export interface SourcesScope {
    /** The files the run judges (relative to cwd). */
    changed?: string[];
    /** Every source file in the repository (relative), when listed: where importers are looked for. Else the changed files and their imports. */
    repo?: string[];
}

export class Sources {
    private readonly homes = new Map<string, ts.SourceFile>();
    private readonly parsed = new Set<string>();
    private readonly resolver?: Resolver;
    private reverse?: Map<string, string[]>;

    constructor(private readonly cwd?: string, private readonly scope: SourcesScope = {}) {
        if (cwd) this.resolver = new Resolver(cwd, scope.repo && new Set(scope.repo.map(file => path.resolve(cwd, file))));
    }

    /** The judged file, parsed from the content given (an edit may not be on disk yet). */
    home(file: string, content: string): ts.SourceFile {
        const name = this.cwd ? path.resolve(this.cwd, file) : file;
        const source = ts.createSourceFile(name, content, ts.ScriptTarget.Latest, true);
        this.homes.set(name, source);
        return source;
    }

    /** The file an import names (relative, or a tsconfig alias), parsed; undefined for a package or a file not there. */
    imported(from: ts.SourceFile, specifier: string): ts.SourceFile | undefined {
        const target = this.resolver?.resolve(from.fileName, specifier);
        return target ? this.parse(target) : undefined;
    }

    /** The files that import this module and mention `name`, parsed: where a call to it can be. */
    importers(module: ts.SourceFile, name: string): ts.SourceFile[] {
        const importers = this.reverseImports().get(module.fileName) ?? [];
        return importers.filter(file => name === '' || (fileText(file) ?? '').includes(name)).map(file => this.parse(file)).filter((s): s is ts.SourceFile => !!s);
    }

    /** Files that import any of these (absolute), up to `hops` imports away, excluding them. */
    dependents(files: string[], hops: number): string[] {
        const seen = new Set(files);
        let frontier = files;
        for (let hop = 0; hop < hops; hop++) {
            frontier = frontier.flatMap(file => this.reverseImports().get(file) ?? []).filter(file => !seen.has(file));
            for (const file of frontier) seen.add(file);
        }
        return [...seen].filter(file => !files.includes(file));
    }

    /** The files this one imports (relative, or a tsconfig alias), as absolute paths. */
    importsOf(file: string): string[] {
        return this.resolver ? fileSpecifiers(file).map(specifier => this.resolver!.resolve(file, specifier)).filter((f): f is string => !!f) : [];
    }

    /** A path relative to the repository, made absolute. */
    absolute(file: string): string {
        return this.cwd ? path.resolve(this.cwd, file) : file;
    }

    private parse(file: string): ts.SourceFile | undefined {
        const home = this.homes.get(file);
        if (home) return home;
        if (!this.parsed.has(file)) {
            if (this.parsed.size >= RUN_BUDGET) throw new LimitReached();
            this.parsed.add(file);
        }
        return fileSource(file);
    }

    /** Module → the files that import it, over the repository's files (or the changed files and their imports). */
    private reverseImports(): Map<string, string[]> {
        if (this.reverse) return this.reverse;
        this.reverse = new Map();
        if (!this.cwd || !this.resolver) return this.reverse;
        for (const file of this.universe()) {
            for (const specifier of fileSpecifiers(file)) {
                const target = this.resolver.resolve(file, specifier);
                if (!target) continue;
                const importers = this.reverse.get(target);
                if (importers) importers.push(file);
                else this.reverse.set(target, [file]);
            }
        }
        return this.reverse;
    }

    private universe(): string[] {
        if (this.scope.repo) return this.scope.repo.map(file => this.absolute(file));
        const changed = (this.scope.changed ?? []).map(file => this.absolute(file));
        return [...new Set([...changed, ...changed.flatMap(file => this.importsOf(file))])];
    }
}
