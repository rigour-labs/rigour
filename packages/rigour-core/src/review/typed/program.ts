/**
 * The project's TypeScript program, built once per review from its own tsconfig.json and, on a person's own
 * machine, its own `typescript` (the compiler version and options then match what the project type-checks with;
 * Rigour's bundled compiler is the fallback). An independent review or one in CI judges code it must not run:
 * there only the bundled compiler is used and `svelte-kit sync` never runs, since the checkout's node_modules
 * (a fork can commit one) would run inside Rigour (`projectCode: false`). What the type checker knows (which literal is typed
 * as T, which property is read where) is what the typed checks reason from. Files outside the
 * program (.svelte, a package under its own tsconfig, and in a review every file neither changed nor importing a
 * changed one) are kept as text and scanned by name only. They can only suppress a finding: a reader, a host or a
 * caller the program does not see may exist, so where one could be (a text file names it) the checks say nothing.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import ownTs from 'typescript';
import type * as TS from 'typescript';
import { installedBin } from '../../utils/installed-bin.js';
import { isTestFile } from '../test-files.js';

export interface TextFile { file: string; text: string }

export interface TypedProgram {
    ts: typeof TS;
    program: TS.Program;
    checker: TS.TypeChecker;
    root: string;
    /** A source file's path relative to the root, posix. */
    rel(sf: TS.SourceFile): string;
    /** The sources (outside node_modules, no declaration files) that are not tests: where a host or a reader counts. */
    appSources: TS.SourceFile[];
    /** Files the program does not type, as text. */
    textFiles: TextFile[];
    inProgram: Set<string>;
    /**
     * Whether the program holds every file the tsconfig includes. When it holds only the changed files and their
     * importers, what it does not see is unknown: a text file that names a type or a function may read, host or call it.
     */
    complete: boolean;
    /** Compiler options in the tsconfig that the bundled compiler does not know, left out of the program (`projectCode: false`). */
    ignoredOptions: string[];
}

const GIT_TIMEOUT_MS = 10_000;

/**
 * Whether the project's own code (its `typescript`, its `svelte-kit`) may run to build the program, and its roots: the
 * changed files (repository-relative), when given, and the tsconfig's files that import one of them, rather than
 * every file the tsconfig includes. A large monorepo's whole file list, with the type packages it pulls in, took more
 * than 4 GB; the changed files, their direct importers and what they import do not. Files left out are read as text,
 * which can suppress a finding and never adds one.
 */
export interface LoadOptions { projectCode: boolean; roots?: string[] }

/**
 * The program; `skip` when this is not a TypeScript project; `notRun` when building it needs the project's own code,
 * which this run may not execute; `error` when it is one that cannot be loaded.
 */
export function loadProgram(root: string, options: LoadOptions): { program: TypedProgram } | { skip: string } | { notRun: string } | { error: string } {
    const tsconfig = path.join(root, 'tsconfig.json');
    if (!fs.existsSync(tsconfig)) return { skip: 'no tsconfig.json' };
    const ts = options.projectCode ? projectTypescript(root) : ownTs as unknown as typeof TS;
    // The bundled compiler may be older than the project's: an option it does not know is left out, not a failed load.
    const tolerateUnknown = !options.projectCode;
    let parsed = parseConfig(ts, tsconfig, tolerateUnknown);
    const needsSync = 'error' in parsed && /\.svelte-kit\//.test(parsed.error);
    if (needsSync && !options.projectCode) return { notRun: "the tsconfig extends .svelte-kit, which `svelte-kit sync` writes, and an independent or CI review never runs the project's code. Never run the sync, or any of the pull request's code, before an enforcing review: set gates.redundancy.enabled: false in the base branch's rigour.yml, or run svelte-kit sync in a separate job with no secrets and pass .svelte-kit/ to the enforcing job as an artifact." };
    if (needsSync && syncSvelteKit(root)) parsed = parseConfig(ts, tsconfig, tolerateUnknown);
    if ('error' in parsed) return { error: `tsconfig.json cannot be loaded: ${parsed.error}` };
    const rootNames = rootsIn(ts, parsed.config, root, options.roots);
    if (!rootNames.length) return { skip: 'no changed file is in the tsconfig' };
    const program = ts.createProgram({ rootNames, options: { ...parsed.config.options, noEmit: true } });
    const rel = (sf: TS.SourceFile) => path.relative(root, sf.fileName).split(path.sep).join('/');
    const sources = program.getSourceFiles().filter(sf => !sf.isDeclarationFile && !sf.fileName.includes('/node_modules/'));
    const inProgram = new Set(sources.map(rel));
    return {
        program: {
            ts, program, checker: program.getTypeChecker(), root, rel,
            appSources: sources.filter(sf => !isTestFile(rel(sf))),
            textFiles: textFiles(root, inProgram),
            inProgram,
            complete: !options.roots,
            ignoredOptions: parsed.ignored,
        },
    };
}

/**
 * The tsconfig's files that are among `roots`, and the tsconfig's files that import one of those (all of them without
 * roots), compared as absolute paths. An importer is where a changed file's members are read and its functions called.
 */
function rootsIn(ts: typeof TS, config: TS.ParsedCommandLine, root: string, roots: string[] | undefined): string[] {
    if (!roots) return config.fileNames;
    const wanted = new Set(roots.map(file => path.resolve(root, file)));
    const changed = config.fileNames.filter(file => wanted.has(path.resolve(file)));
    return changed.length ? [...changed, ...importersOf(ts, config, root, new Set(changed.map(file => path.resolve(file))))] : [];
}

/**
 * The tsconfig's files that import one of `targets`, read with `ts.preProcessFile` (no program). Only a specifier whose
 * last segment names a target (its file name, or its folder for an index file) is resolved, so the cost stays a read of
 * each file's text.
 */
function importersOf(ts: typeof TS, config: TS.ParsedCommandLine, root: string, targets: Set<string>): string[] {
    const names = new Set<string>();
    for (const target of targets) {
        const stem = path.basename(target).replace(/\.[cm]?tsx?$/, '');
        names.add(stem === 'index' ? path.basename(path.dirname(target)) : stem);
    }
    const cache = ts.createModuleResolutionCache(root, name => name, config.options);
    const importers: string[] = [];
    for (const file of config.fileNames) {
        if (targets.has(path.resolve(file))) continue;
        let text: string;
        try {
            text = fs.readFileSync(file, 'utf8');
        } catch {
            continue;
        }
        const imports = ts.preProcessFile(text, true, true).importedFiles.map(i => i.fileName);
        const hit = imports.some(spec => {
            if (!names.has(spec.split('/').pop()!.replace(/\.[cm]?[jt]sx?$/, ''))) return false;
            const resolved = ts.resolveModuleName(spec, file, config.options, ts.sys, cache).resolvedModule?.resolvedFileName;
            return !!resolved && targets.has(path.resolve(resolved));
        });
        if (hit) importers.push(file);
    }
    return importers;
}

function projectTypescript(root: string): typeof TS {
    try {
        return createRequire(path.join(root, 'package.json'))('typescript') as typeof TS;
    } catch {
        return ownTs as unknown as typeof TS;
    }
}

/** "Unknown compiler option 'x'." and its "Did you mean" form: the compiler then leaves the option out of the parsed options. */
const UNKNOWN_OPTION_CODES = new Set([5023, 5025]);

function parseConfig(ts: typeof TS, tsconfig: string, tolerateUnknown: boolean): { config: TS.ParsedCommandLine; ignored: string[] } | { error: string } {
    try {
        const config = ts.getParsedCommandLineOfConfigFile(tsconfig, {}, {
            ...ts.sys,
            onUnRecoverableConfigFileDiagnostic: diagnostic => {
                throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
            },
        });
        if (!config) return { error: 'unreadable' };
        // A missing `extends` target or an unknown option is a diagnostic, not an exception; tsc would fail on it too.
        const diagnostics = config.errors.filter(d => d.category === ts.DiagnosticCategory.Error);
        const unknown = tolerateUnknown ? diagnostics.filter(d => UNKNOWN_OPTION_CODES.has(d.code)) : [];
        const text = (d: TS.Diagnostic) => ts.flattenDiagnosticMessageText(d.messageText, '\n');
        const errors = diagnostics.filter(d => !unknown.includes(d)).map(text);
        const ignored = unknown.map(d => /'([^']+)'/.exec(text(d))?.[1] ?? text(d));
        return errors.length ? { error: errors.join('; ') } : { config, ignored };
    } catch (error: any) {
        return { error: String(error.message ?? error) };
    }
}

/** A SvelteKit tsconfig extends a generated one; `svelte-kit sync` writes it (never downloaded: the project's own binary or nothing). */
function syncSvelteKit(root: string): boolean {
    const bin = installedBin(root, root, 'svelte-kit');
    if (!bin) return false;
    return spawnSync(bin, ['sync'], { cwd: root, stdio: 'ignore', timeout: 120_000 }).status === 0;
}

function textFiles(root: string, inProgram: Set<string>): TextFile[] {
    const listed = spawnSync('git', ['ls-files', '--', '*.svelte', '*.ts', '*.js'], { cwd: root, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
    if (listed.status !== 0) return [];
    const files: TextFile[] = [];
    for (const file of listed.stdout.split('\n')) {
        if (!file || inProgram.has(file) || file.endsWith('.d.ts') || isTestFile(file)) continue;
        try {
            files.push({ file, text: fs.readFileSync(path.join(root, file), 'utf8') });
        } catch {
            // deleted in the working tree
        }
    }
    return files;
}
