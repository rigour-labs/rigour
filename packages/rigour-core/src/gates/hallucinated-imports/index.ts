/**
 * Hallucinated Imports Gate
 *
 * Detects imports that reference modules which don't exist in the project.
 * This is an AI-specific failure mode — LLMs confidently generate import
 * statements for packages, files, or modules that were never installed
 * or created.
 *
 * Supported languages (v3.0.1):
 *   JS/TS  — package.json deps, node_modules fallback, Node.js builtins (22.x)
 *   Python — stdlib whitelist (3.12+), relative imports, local module resolution
 *   Go     — stdlib whitelist (1.22+), go.mod module path, aliased imports
 *   Ruby   — stdlib whitelist (3.3+), Gemfile parsing, require + require_relative
 *   C#     — .NET 8 framework namespaces, .csproj NuGet parsing, using directives
 *   Rust   — std/core/alloc crates, Cargo.toml deps, use/extern crate statements
 *   Java   — java/javax/jakarta stdlib, build.gradle + pom.xml deps, import statements
 *   Kotlin — kotlin/kotlinx stdlib, Gradle deps, import statements
 *
 * In Ruby, C#, Java and Kotlin a manifest cannot prove an import wrong, so what it does not explain is a note
 * (used-elsewhere.ts).
 */

import { Gate, GateContext } from '../base.js';
import { Failure, Provenance } from '../../types/index.js';
import { FileScanner } from '../../utils/scanner.js';
import { Logger } from '../../utils/logger.js';
import { languageAdapters } from '../language-adapters/index.js';
import fs from 'fs-extra';
import path from 'path';
import { isNodeBuiltin, isPythonStdlib } from '../hallucinated-imports-stdlib.js';
import { checkGoImports, checkRubyImports, checkCSharpImports, checkRustImports, checkJavaKotlinImports } from '../hallucinated-imports-lang.js';
import { checkJSImports, collectJSImportSpecs, type JsImportContext } from './js-resolver.js';
import { NuxtRoots, SvelteKitRoots } from './framework-modules.js';
import { checkPyImports } from './python-resolver.js';
import { discoverWorkspacePackages, loadPackageJson, workspaceManifests } from './manifest-discovery.js';
import { lockedPackages, MAX_LOCKFILE_BYTES } from './lockfile-packages.js';
import { repoReader } from './repo-reader.js';
import { unreadPackageExtends } from './tsconfig-paths.js';
import { ProjectImports } from './used-elsewhere.js';

/** A tsconfig bigger than this is not one. */
const TSCONFIG_BYTES = 8 * 1024 * 1024;
import { installedNodeModules } from '../../utils/node-modules.js';

export interface HallucinatedImport {
    file: string;
    line: number;
    importPath: string;
    type: 'relative' | 'package' | 'python' | 'go' | 'ruby' | 'csharp' | 'rust' | 'java' | 'kotlin';
    reason: string;
    /** The resolver could not read what the file may import (no manifest found): a note, never a block. */
    uncertain?: boolean;
    /** Why it could not, when not a missing manifest. */
    uncertainWhy?: string;
    /** A named import the module resolves but does not export: that name. */
    name?: string;
}

export interface HallucinatedImportsConfig {
    enabled?: boolean;
    ignore_patterns?: string[];
}

export class HallucinatedImportsGate extends Gate {
    private config: Required<Omit<HallucinatedImportsConfig, 'ignore_patterns'>> & { ignore_patterns: string[] };

    constructor(config: HallucinatedImportsConfig = {}) {
        super('hallucinated-imports', 'Hallucinated Import Detection');
        this.config = {
            enabled: config.enabled ?? true,
            ignore_patterns: config.ignore_patterns ?? [
                '\\.css$', '\\.scss$', '\\.less$', '\\.svg$', '\\.png$', '\\.jpg$',
                '\\.json$', '\\.wasm$', '\\.graphql$', '\\.gql$',
            ],
        };
    }

    protected get provenance(): Provenance { return 'ai-drift'; }

    async run(context: GateContext): Promise<Failure[]> {
        if (!this.config.enabled) return [];

        const failures: Failure[] = [];
        const hallucinated: HallucinatedImport[] = [];

        const defaultPatterns = ['**/*.{ts,js,tsx,jsx,py,go,rb,cs,rs,java,kt}'];
        // Imports can target component files that are not scanned themselves.
        const resolutionPatterns = ['**/*.{ts,js,tsx,jsx,mjs,cjs,py,go,rb,cs,rs,java,kt,svelte,vue,astro}'];
        const scanPatterns = context.patterns || defaultPatterns;
        const builtInIgnore = ['**/node_modules/**', '**/dist/**', '**/build/**',
            '**/examples/**', '**/studio-dist/**', '**/.next/**', '**/coverage/**',
            '**/*.test.*', '**/*.spec.*', '**/__tests__/**',
            '**/.venv/**', '**/venv/**', '**/vendor/**', '**/bin/Debug/**', '**/bin/Release/**', '**/obj/**',
            '**/target/debug/**', '**/target/release/**', '**/out/**', '**/.gradle/**', '**/gradle/**'];
        const files = await FileScanner.findFiles({
            cwd: context.cwd,
            patterns: scanPatterns,
            ignore: [...(context.ignore || []), ...builtInIgnore],
        });
        const analyzableFiles = files.filter(file => !this.shouldSkipFile(file));

        Logger.info(`Hallucinated Imports: Scanning ${analyzableFiles.length} files`);

        // Resolve against the whole project, not the scanned set: a scoped
        // review scans changed files only, and imports may target components.
        // The repository's own ignore list is left out here: it means "don't scan", and an ignored file still exists.
        const resolutionFiles = await FileScanner.findFiles({ cwd: context.cwd, patterns: resolutionPatterns, ignore: builtInIgnore });
        const projectFiles = new Set(resolutionFiles.map(f => f.replace(/\\/g, '/')));
        const jsContext = await this.jsContext(context.cwd, projectFiles, hallucinated, { untrusted: context.untrusted, trustedRef: context.trustedRef });

        const project = new ProjectImports(context.cwd);

        for (const file of analyzableFiles) {
            try {
                const fullPath = path.join(context.cwd, file);
                const content = await fs.readFile(fullPath, 'utf-8');
                const ext = path.extname(file);
                const adapter = languageAdapters.getAdapter(file);
                if (!adapter) continue;

                switch (adapter.id) {
                    case 'js':
                        await checkJSImports(content, file, jsContext);
                        break;
                    case 'python':
                        await checkPyImports(content, file, context.cwd, projectFiles, hallucinated);
                        break;
                    case 'go':
                        checkGoImports(content, file, context.cwd, projectFiles, hallucinated);
                        break;
                    case 'ruby':
                        checkRubyImports(content, file, context.cwd, projectFiles, hallucinated, project);
                        break;
                    case 'csharp':
                        checkCSharpImports(content, file, context.cwd, projectFiles, hallucinated, project);
                        break;
                    case 'rust':
                        checkRustImports(content, file, context.cwd, projectFiles, hallucinated);
                        break;
                    case 'java':
                        checkJavaKotlinImports(content, file, ext, context.cwd, projectFiles, hallucinated, project);
                        break;
                }
            } catch (e) { }
        }

        // 7.5 and earlier gave one finding per file (and one note per file), keyed on all of that file's imports. A
        // dismissal recorded then still holds: each import of a group carries the group's message as its legacy key.
        const groups = new Map<string, HallucinatedImport[]>();
        for (const h of hallucinated) {
            const group = `${h.uncertain ? 'note' : 'block'}\u0000${h.file}`;
            groups.set(group, [...(groups.get(group) ?? []), h]);
        }
        for (const imports of groups.values()) {
            const legacyKeyDetails = imports.length > 1 ? groupedDetails(imports) : undefined;
            for (const h of imports) {
                const failure = this.importFailure(h);
                failures.push(legacyKeyDetails ? { ...failure, legacyKeyDetails } : failure);
            }
        }
        return failures;
    }

    /**
     * One finding per import, naming the specifier as written, its file and its line in the title and the hint, so
     * every place a finding is shown (the terminal, the stop hook, a fix packet) says which import. An import the
     * resolver could not check (no manifest, an unread tsconfig, unbuilt output) is a note, never a block.
     */
    private importFailure(h: HallucinatedImport): Failure {
        const where = `${h.file}:${h.line}`;
        const detail = `  L${h.line}: import '${h.importPath}' — ${h.reason}`;
        if (h.uncertain) {
            const why = h.uncertainWhy;
            return {
                ...this.createFailure(
                    `Imports that could not be checked in ${h.file} (${why ?? 'no manifest found for it'}):\n${detail}`,
                    [h.file],
                    why
                        ? `Rigour could not tell whether '${h.importPath}' (${where}) resolves: ${why}. Check it.`
                        : `Rigour found no manifest (Cargo.toml) for ${h.file}, so it cannot tell whether '${h.importPath}' (${where}) is declared. Check it, or add the manifest.`,
                    `Import '${h.importPath}' could not be checked`,
                    h.line,
                    undefined,
                    'low'
                ),
                advisory: true,
                keyDetails: `unchecked import '${h.importPath}'`,
            };
        }
        if (h.name) {
            return {
                ...this.createFailure(
                    `Hallucinated imports in ${h.file}:\n${detail}`,
                    [h.file],
                    `'${h.name}' from '${h.importPath}' (${where}) does not exist: ${h.reason}. Import a name the module exports, or export it; AI models often "hallucinate" functions a module never had.`,
                    `Import '${h.name}' from '${h.importPath}' does not exist`,
                    h.line,
                    undefined,
                    'critical'
                ),
                lines: [h.line],
            };
        }
        return {
            ...this.createFailure(
                `Hallucinated imports in ${h.file}:\n${detail}`,
                [h.file],
                `'${h.importPath}' (${where}) does not resolve: ${h.reason}. Remove it or replace it with a module that exists; AI models often "hallucinate" package names and file paths.`,
                `Import '${h.importPath}' does not resolve`,
                h.line,
                undefined,
                'critical'
            ),
            lines: [h.line],
            // Keyed on the specifier, never its line: a dismissal holds when lines are added above the import.
            keyDetails: `unresolved import '${h.importPath}'`,
        };
    }

    /**
     * The JS/TS imports of one file an agent just wrote, checked as the review checks them, for the edit hook
     * (hooks/checker.ts). It lists no files: relative imports and path aliases resolve on disk, and workspace
     * packages are read from the workspace globs, as in the review. Imports that do not resolve, notes (uncertain) among them.
     */
    async checkEditedFile(cwd: string, file: string, content: string): Promise<HallucinatedImport[]> {
        if (!this.config.enabled) return [];
        // Read once per checkout for this gate: the hook checks a file as edited and as committed.
        let pending = this.editContexts.get(cwd);
        if (!pending) {
            pending = this.jsContext(cwd, new Set(), [], {});
            this.editContexts.set(cwd, pending);
        }
        const context = await pending;
        const from = context.hallucinated.length;
        await checkJSImports(content, file, context);
        return context.hallucinated.splice(from);
    }

    private readonly editContexts = new Map<string, Promise<JsImportContext>>();

    /** What a JS/TS import check needs besides the file; `projectFiles` lists the files resolution may find. */
    private async jsContext(
        cwd: string, projectFiles: Set<string>, hallucinated: HallucinatedImport[], trust: { untrusted?: boolean; trustedRef?: string },
    ): Promise<JsImportContext> {
        const packageJson = await loadPackageJson(cwd);
        const rootDeps = new Set([
            // A package importing itself by its own name (type tests, examples) is Node's self-reference.
            ...(typeof packageJson?.name === 'string' ? [packageJson.name] : []),
            ...Object.keys(packageJson?.dependencies || {}),
            ...Object.keys(packageJson?.devDependencies || {}),
            ...Object.keys(packageJson?.peerDependencies || {}),
            ...Object.keys(packageJson?.optionalDependencies || {}),
        ]);
        // Workspace packages, from their manifests: the project list holds source files, never a package.json.
        for (const wp of await discoverWorkspacePackages(cwd, new Set(await workspaceManifests(cwd)))) rootDeps.add(wp);

        // An independent or CI review never trusts a node_modules the pull request committed or linked (utils/node-modules.ts).
        const hasNodeModules = installedNodeModules(cwd, !!trust.untrusted);
        // What the pull request could steer (a tsconfig's extends, what its lockfile "installs") is read at the base.
        const unread = hasNodeModules ? undefined : unreadPackageExtends(cwd, repoReader(cwd, trust.trustedRef, TSCONFIG_BYTES), hasNodeModules);
        return {
            cwd, projectFiles, rootDeps, depCacheByDir: new Map(), hasNodeModules, hallucinated, tsPathCacheByDir: new Map(),
            ...(hasNodeModules ? {} : {
                lockedPackages: lockedPackages(repoReader(cwd, trust.trustedRef, MAX_LOCKFILE_BYTES)),
                lockfileWhere: trust.trustedRef ? "the base branch's lockfile" : 'the lockfile',
                ...(unread ? { unreadExtends: unread } : {}),
            }),
            kitRoots: new SvelteKitRoots(cwd),
            nuxtRoots: new NuxtRoots(cwd),
            shouldIgnore: (importPath) => this.shouldIgnore(importPath),
            resolveRelativeImport: (fromFile, importPath, files) => this.resolveRelativeImport(fromFile, importPath, files),
            resolveRelativeFile: (fromFile, importPath, files) => this.resolveRelativeFile(fromFile, importPath, files),
            extractPackageName: (importPath) => this.extractPackageName(importPath),
        };
    }

    private resolveRelativeFile(fromFile: string, importPath: string, projectFiles: Set<string>): string | undefined {
        const resolved = path.join(path.dirname(fromFile), importPath).replace(/\\/g, '/');
        return this.buildImportCandidates(resolved).find(c => projectFiles.has(c));
    }

    private resolveRelativeImport(fromFile: string, importPath: string, projectFiles: Set<string>): boolean {
        const dir = path.dirname(fromFile);
        const resolved = path.join(dir, importPath).replace(/\\/g, '/');
        const candidates = this.buildImportCandidates(resolved);
        return candidates.some(c => projectFiles.has(c));
    }

    private extractPackageName(importPath: string): string {
        if (importPath.startsWith('@')) {
            const parts = importPath.split('/');
            return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : importPath;
        }
        return importPath.split('/')[0];
    }

    private shouldIgnore(importPath: string): boolean {
        return this.config.ignore_patterns.some(pattern => new RegExp(pattern).test(importPath));
    }

    private buildImportCandidates(resolvedPath: string): string[] {
        const extension = path.extname(resolvedPath).toLowerCase();
        const sourceExtensions = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.d.ts'];
        const runtimeExtensions = new Set(['.js', '.jsx', '.mjs', '.cjs']);

        let candidates: string[] = [];
        if (runtimeExtensions.has(extension)) {
            const withoutExt = resolvedPath.slice(0, -extension.length);
            candidates = [
                ...sourceExtensions.map(ext => withoutExt + ext),
                ...sourceExtensions.map(ext => `${withoutExt}/index${ext}`),
                resolvedPath,
                `${resolvedPath}/index`,
            ];
        } else if (extension && sourceExtensions.includes(extension)) {
            candidates = [resolvedPath, `${resolvedPath}/index`];
        } else {
            candidates = [
                ...sourceExtensions.map(ext => resolvedPath + ext),
                ...sourceExtensions.map(ext => `${resolvedPath}/index${ext}`),
            ];
        }

        return [...new Set(candidates)];
    }

    private shouldSkipFile(file: string): boolean {
        const normalized = file.replace(/\\/g, '/');
        return (
            /(^|\/)next-env\.d\.ts$/.test(normalized) ||
            normalized.includes('/examples/') ||
            normalized.includes('/studio-dist/') ||
            normalized.includes('/__tests__/') ||
            /\.test\.[^.]+$/i.test(normalized) ||
            /\.spec\.[^.]+$/i.test(normalized)
        );
    }
}

/** The message 7.5 and earlier gave one file's imports in a single finding (or note), which its dismissals were keyed on. */
function groupedDetails(imports: HallucinatedImport[]): string {
    const { file, uncertain, uncertainWhy } = imports[0];
    const details = imports.map(i => `  L${i.line}: import '${i.importPath}' — ${i.reason}`).join('\n');
    return uncertain
        ? `Imports that could not be checked in ${file} (${uncertainWhy ?? 'no manifest found for it'}):\n${details}`
        : `Hallucinated imports in ${file}:\n${details}`;
}
