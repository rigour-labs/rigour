/**
 * The files one run of the check may read beside the ones it judges, shared by every write in the run: syntax trees
 * from the process-wide file cache, and the repository's import graph, built once and only when a write's rows come
 * from a caller. Call sites are looked for only in the files that import the module (reverse imports), never in
 * every file. A run parses at most `RUN_BUDGET` files for the flow; past it, a write is not judged (limit).
 */
import path from 'path';
import ts from 'typescript';
import { fileSource, fileSpecifiers, fileText } from './file-cache.js';
import { gitImportGraph } from './git-imports.js';
import { CHECK_BOUNDS, EDIT_BOUNDS, type Bounds } from './bounds.js';
import { ImportIndex, textHoldsWrite } from './import-index.js';
import { pathKey } from './path-key.js';
import { Resolver } from './resolver.js';
import { LimitReached } from './shape.js';
import { unjudgedLabel } from './unjudged.js';

const RUN_BUDGET = 1000;
const UNRESOLVED = 'importers not searched: no import in the repository could be resolved';
/** A way to reach a module that names none of its exports. */
const INDIRECT = /\bexport\s*\*|\brequire\s*\(|\bimport\s*\(/;

export interface SourcesScope {
    /** The files the run judges (relative to cwd). */
    changed?: string[];
    /** Every source file in the repository (relative), when listed: where importers are looked for. */
    repo?: string[];
    /**
     * Without a list, read the import graph from git (the edit hook: one file at a time, no index of the repository to
     * build). Else the changed files and their imports are all there is.
     */
    grep?: boolean;
    /** How long (ms) following may take, reading the git graph included; past it, a limit is reached. */
    budgetMs?: number;
    /** How far to follow; by default the edit hook's (with `grep`) or `rigour check`'s. */
    bounds?: Bounds;
}

export class Sources {
    private readonly homes = new Map<string, ts.SourceFile>();
    private readonly parsed = new Set<string>();
    private readonly resolver?: Resolver;
    private graph?: ImportIndex;
    private deadline?: number;

    /** How far this run follows rows. */
    readonly bounds: Bounds;

    constructor(private readonly cwd?: string, private readonly scope: SourcesScope = {}) {
        this.bounds = scope.bounds ?? (scope.grep ? EDIT_BOUNDS : CHECK_BOUNDS);
        if (cwd) this.resolver = new Resolver(cwd, scope.repo && new Set(scope.repo.map(file => path.resolve(cwd, file))));
    }

    /** The judged file, parsed from the content given (an edit may not be on disk yet). */
    home(file: string, content: string): ts.SourceFile {
        const name = this.cwd ? pathKey(path.resolve(this.cwd, file)) : file;
        const source = ts.createSourceFile(name, content, ts.ScriptTarget.Latest, true);
        this.homes.set(name, source);
        return source;
    }

    /** The file an import names (relative, or a tsconfig alias), parsed; undefined for a package or a file not there. */
    imported(from: ts.SourceFile, specifier: string): ts.SourceFile | undefined {
        const target = this.resolver?.resolve(from.fileName, specifier);
        return target ? this.parse(target) : undefined;
    }

    /**
     * The files that import this module and mention `name`, or that may reach it another way (`export *`, `require()`,
     * `import()`), parsed: where a call to it can be.
     */
    importers(module: ts.SourceFile, name: string): ts.SourceFile[] {
        const importers = this.importersOf(module.fileName);
        const mentions = (text: string) => name === '' || text.includes(name) || INDIRECT.test(text);
        return importers.filter(file => mentions(fileText(file) ?? '')).map(file => this.parse(file)).filter((s): s is ts.SourceFile => !!s);
    }

    /** The files this one imports (relative, or a tsconfig alias), as absolute paths. */
    importsOf(file: string): string[] {
        return this.resolver ? fileSpecifiers(file).map(specifier => this.resolver!.resolve(file, specifier)).filter((f): f is string => !!f) : [];
    }

    /** An absolute path as the repository names it (relative, with forward slashes). */
    relative(file: string): string {
        return this.cwd ? path.relative(this.cwd, file).split(path.sep).join('/') : file;
    }

    /** A path relative to the repository, made absolute. */
    absolute(file: string): string {
        return this.cwd ? pathKey(path.resolve(this.cwd, file)) : file;
    }

    /** Throws `LimitReached` once the run's time is up, naming the time allowed (`rigour check` has no such limit). */
    checkTime(): void {
        if (this.scope.budgetMs === undefined) return;
        this.deadline ??= Date.now() + this.scope.budgetMs;
        if (Date.now() > this.deadline) throw this.outOfTime();
    }

    private outOfTime(): LimitReached {
        return new LimitReached(`${unjudgedLabel('limit')}: past the ${this.scope.budgetMs} ms allowed${this.bounds.hint}`);
    }

    /** The files that import this module (absolute). */
    importersOf(target: string): string[] {
        this.checkTime();
        const index = this.index();
        if (index.unresolved) throw new LimitReached(UNRESOLVED, true);
        return index.importersOf(target);
    }

    /** The files this one imports, from the run's graph (or read from the file when the graph does not have it). */
    calleesOf(file: string): string[] {
        return this.index().calleesOf(file) ?? this.importsOf(file);
    }

    /** The file may hold a write: from the graph's list when it has one, else from its text (never reading the graph for it). */
    holdsWrite(file: string): boolean {
        return this.graph ? this.graph.holdsWrite(file) : textHoldsWrite(file);
    }

    private parse(file: string): ts.SourceFile | undefined {
        const home = this.homes.get(file);
        if (home) return home;
        this.checkTime();
        if (!this.parsed.has(file)) {
            // The same in every run, so no hint.
            if (this.parsed.size >= RUN_BUDGET) throw new LimitReached(`${unjudgedLabel('limit')}: more than ${RUN_BUDGET} files parsed in one run`);
            this.parsed.add(file);
        }
        return fileSource(file);
    }

    /** The import graph, both ways: over the repository's files, its git graph, or the changed files and their imports. */
    private index(): ImportIndex {
        if (this.graph) return this.graph;
        if (!this.cwd || !this.resolver) return (this.graph = new ImportIndex([], undefined));
        // Reading the graph is part of the run's time: past it, a limit is reached (and the next call tries again).
        const graph = !this.scope.repo && this.scope.grep ? this.gitGraph(this.cwd) : undefined;
        const resolver = graph ? new Resolver(this.cwd, new Set(graph.files)) : this.resolver;
        return (this.graph = new ImportIndex(graph?.imports ?? this.universeImports(), resolver, graph && new Set(graph.writes)));
    }

    /** The git import graph within what is left of the run's time; out of it (no other reason given), the time allowed is said. */
    private gitGraph(cwd: string): ReturnType<typeof gitImportGraph> {
        try {
            return gitImportGraph(cwd, this.remainingMs(), this.scope.changed);
        } catch (error) {
            if (error instanceof LimitReached && !error.note && !error.unsearched) throw this.outOfTime();
            throw error;
        }
    }

    /** What is left of the run's time (ms), or undefined when it has no limit. */
    private remainingMs(): number | undefined {
        if (this.scope.budgetMs === undefined) return undefined;
        this.checkTime();
        return Math.max(0, this.deadline! - Date.now());
    }

    /** Each import over the repository's files, or the changed files and their imports: the file and the specifier. */
    private universeImports(): [string, string][] {
        const changed = (this.scope.changed ?? []).map(file => this.absolute(file));
        const files = this.scope.repo ? this.scope.repo.map(file => this.absolute(file)) : [...new Set([...changed, ...changed.flatMap(file => this.importsOf(file))])];
        return files.flatMap(file => fileSpecifiers(file).map((specifier): [string, string] => [file, specifier]));
    }
}
