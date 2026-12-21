/**
 * Stable identities for calls and functions, shared by learning and scanning.
 *
 * The same identity must come out of the code before a fix, the fixed code
 * and the rest of the repository, so declaration keys are cwd-relative and
 * function keys are name paths (`Class.method`, `outer>inner`), not positions.
 */
import fs from 'fs';
import { builtinModules } from 'module';
import path from 'path';
import ts from 'typescript';
import { isFunctionLike, propertyNameText, symbolOf, unwrap } from '../ast.js';
import type { CalleeMatcher } from './types.js';

export type Invocation = ts.CallExpression | ts.NewExpression;

export function isInvocation(node: ts.Node): node is Invocation {
    return ts.isCallExpression(node) || ts.isNewExpression(node);
}

export function invocationArgs(call: Invocation): readonly ts.Expression[] {
    return call.arguments ?? [];
}

/** Last name of the callee: `fetch` for `deps.fetch(...)`, `Response` for `new Response(...)`. */
export function calleeNameOf(call: Invocation): string | undefined {
    const callee = unwrap(call.expression);
    if (ts.isIdentifier(callee)) return callee.text;
    if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
    return undefined;
}

export function calleeTextOf(call: Invocation): string {
    return call.expression.getText(call.getSourceFile()).replace(/\s+/g, '');
}

/**
 * `<file>#<qualified name>` of the declaration the callee resolves to: a cwd-relative path inside the project,
 * `lib:<package>/<path inside it>` for a library (`lib:undici-types/fetch.d.ts`, `@types/` left off), so two packages
 * that both declare `request` in an `index.d.ts` are two APIs. TypeScript's own lib files stay `lib:lib.dom.d.ts`, and a
 * file with no package.json above it `lib:<file name>`.
 */
export function calleeDeclarationOf(checker: ts.TypeChecker, cwd: string, call: Invocation): string | undefined {
    const decl = symbolOf(checker, call.expression)?.declarations?.[0];
    if (!decl) return undefined;
    const file = decl.getSourceFile().fileName;
    const relative = path.relative(cwd, file).replace(/\\/g, '/');
    const where = relative.startsWith('..') || relative.includes('node_modules/') ? `lib:${libraryPath(file)}` : relative;
    return `${where}#${qualifiedName(decl)}`;
}

/**
 * A declaration key as keys were before they named the package (`lib:<file name>#<name>`), the form rules learned
 * then were saved with: compile.ts matches a saved rule's key in that form against a call's key in this one.
 */
export function legacyDeclarationKey(key: string): string {
    const at = key.indexOf('#');
    const where = at < 0 ? key : key.slice(0, at);
    if (!where.startsWith('lib:')) return key;
    return `lib:${path.posix.basename(where.slice('lib:'.length))}${at < 0 ? '' : key.slice(at)}`;
}

/** Whether a declaration key is in the form before packages were named: `lib:` and a bare file name. */
export function isLegacyDeclarationKey(key: string): boolean {
    const at = key.indexOf('#');
    const where = at < 0 ? key : key.slice(0, at);
    return where.startsWith('lib:') && !where.includes('/');
}

const packages = new Map<string, { name: string; root: string } | null>();

/** `<package name>/<path inside the package>` of a library file, or its file name when no package can be read. */
function libraryPath(file: string): string {
    const base = path.basename(file);
    const owner = owningPackage(path.dirname(file));
    // TypeScript's own declarations (`lib.dom.d.ts`, `lib.es2020.promise.d.ts`) are one standard library.
    if (!owner || (owner.name === 'typescript' && /^lib\..*\.d\.ts$/.test(base))) return base;
    const inside = path.relative(owner.root, file).replace(/\\/g, '/');
    return `${owner.name.replace(/^@types\//, '')}/${inside}`;
}

/** The nearest package.json at or above `dir` that names a package. */
function owningPackage(dir: string): { name: string; root: string } | undefined {
    const seen: string[] = [];
    let found: { name: string; root: string } | null | undefined;
    for (let current = dir; ; current = path.dirname(current)) {
        if (packages.has(current)) {
            found = packages.get(current);
            break;
        }
        seen.push(current);
        found = packageAt(current);
        if (found) break;
        if (path.dirname(current) === current) {
            found = null;
            break;
        }
    }
    for (const at of seen) packages.set(at, found ?? null);
    return found ?? undefined;
}

function packageAt(dir: string): { name: string; root: string } | undefined {
    try {
        const name = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))?.name;
        return typeof name === 'string' && name.trim() ? { name: name.trim(), root: dir } : undefined;
    } catch {
        return undefined;
    }
}

export function calleeKey(checker: ts.TypeChecker, cwd: string, call: Invocation, level: CalleeMatcher['level']): string | undefined {
    if (level === 'name') return calleeNameOf(call);
    if (level === 'text') return calleeTextOf(call);
    if (level === 'import') return calleeImportOf(cwd, call);
    return calleeDeclarationOf(checker, cwd, call);
}

const BUILTINS = new Set(builtinModules);

/**
 * `<module>#<name>` of the import a callee comes from, read from the file's own imports and top-level `require`s, so
 * a call is identified without its types (a checkout with no node_modules, plain JavaScript): `exec(...)` after
 * `import { exec } from 'node:child_process'` is `child_process#exec`; `cp.execSync(...)` after
 * `import cp from 'child_process'` is `child_process#execSync`; a relative import names the repository file without
 * its extension (`packages/vite/src/node/utils#normalizePath`). Undefined for a callee bound any other way.
 */
export function calleeImportOf(cwd: string, call: Invocation): string | undefined {
    const callee = unwrap(call.expression);
    let local: string;
    let member: string | undefined;
    if (ts.isIdentifier(callee)) local = callee.text;
    else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
        local = callee.expression.text;
        member = callee.name.text;
    } else return undefined;
    const sf = call.getSourceFile();
    const binding = importBindings(cwd, sf).get(local);
    if (!binding || isShadowed(call, local)) return undefined;
    const builtin = BUILTINS.has(binding.module);
    if (binding.kind === 'named') return member ? `${binding.module}#${binding.name}.${member}` : `${binding.module}#${binding.name}`;
    if (!member) return binding.kind === 'default' ? `${binding.module}#default` : undefined;
    // A Node module's default export and namespace are the module itself: `cp.exec` is `child_process#exec`.
    return binding.kind === 'namespace' || builtin ? `${binding.module}#${member}` : `${binding.module}#default.${member}`;
}

/** Whether `name` is declared again between `node` and the top level: a parameter or a local that hides the import. */
function isShadowed(node: ts.Node, name: string): boolean {
    for (let scope: ts.Node | undefined = node.parent; scope && !ts.isSourceFile(scope); scope = scope.parent) {
        if (isFunctionLike(scope) && scope.parameters.some(p => bindsName(p.name, name))) return true;
        if (ts.isCatchClause(scope) && scope.variableDeclaration && bindsName(scope.variableDeclaration.name, name)) return true;
        if ((ts.isForStatement(scope) || ts.isForOfStatement(scope) || ts.isForInStatement(scope)) && scope.initializer
            && ts.isVariableDeclarationList(scope.initializer) && scope.initializer.declarations.some(d => bindsName(d.name, name))) return true;
        const statements = ts.isBlock(scope) || ts.isModuleBlock(scope) || ts.isCaseClause(scope) || ts.isDefaultClause(scope) ? scope.statements : undefined;
        for (const stmt of statements ?? []) {
            if (ts.isVariableStatement(stmt) && stmt.declarationList.declarations.some(d => bindsName(d.name, name))) return true;
            if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name?.text === name) return true;
        }
    }
    return false;
}

function bindsName(binding: ts.BindingName, name: string): boolean {
    if (ts.isIdentifier(binding)) return binding.text === name;
    return binding.elements.some(el => !ts.isOmittedExpression(el) && bindsName(el.name, name));
}

interface ImportBinding { module: string; kind: 'named' | 'default' | 'namespace'; name: string }

const bindingsCache = new WeakMap<ts.SourceFile, Map<string, ImportBinding>>();

/** Local name -> where it was imported from, for a file's static imports and top-level `require` calls. */
function importBindings(cwd: string, sf: ts.SourceFile): Map<string, ImportBinding> {
    const cached = bindingsCache.get(sf);
    if (cached) return cached;
    const bindings = new Map<string, ImportBinding>();
    const add = (local: string, binding: ImportBinding) => { if (!bindings.has(local)) bindings.set(local, binding); };
    for (const stmt of sf.statements) {
        if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.importClause && !stmt.importClause.isTypeOnly) {
            const module = moduleKey(cwd, sf, stmt.moduleSpecifier.text);
            const clause = stmt.importClause;
            if (clause.name) add(clause.name.text, { module, kind: 'default', name: 'default' });
            const named = clause.namedBindings;
            if (named && ts.isNamespaceImport(named)) add(named.name.text, { module, kind: 'namespace', name: '*' });
            if (named && ts.isNamedImports(named)) {
                for (const el of named.elements) if (!el.isTypeOnly) add(el.name.text, { module, kind: 'named', name: (el.propertyName ?? el.name).text });
            }
        }
        if (ts.isVariableStatement(stmt)) {
            for (const decl of stmt.declarationList.declarations) {
                const specifier = requiredModule(decl.initializer);
                if (specifier === undefined) continue;
                const module = moduleKey(cwd, sf, specifier);
                if (ts.isIdentifier(decl.name)) add(decl.name.text, { module, kind: 'namespace', name: '*' });
                else if (ts.isObjectBindingPattern(decl.name)) {
                    for (const el of decl.name.elements) {
                        if (!ts.isIdentifier(el.name)) continue;
                        const imported = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text;
                        add(el.name.text, { module, kind: 'named', name: imported });
                    }
                }
            }
        }
    }
    bindingsCache.set(sf, bindings);
    return bindings;
}

/** `x` in `require('x')`. */
function requiredModule(init: ts.Expression | undefined): string | undefined {
    if (!init) return undefined;
    const expr = unwrap(init);
    if (!ts.isCallExpression(expr) || !ts.isIdentifier(expr.expression) || expr.expression.text !== 'require') return undefined;
    const [arg] = expr.arguments;
    return arg && ts.isStringLiteral(arg) ? arg.text : undefined;
}

/**
 * A module as a stable key: a Node built-in without `node:` (`node:child_process` and `child_process` are one module),
 * a package as written, a relative import as the repository-relative file without its extension or `/index`.
 */
function moduleKey(cwd: string, sf: ts.SourceFile, specifier: string): string {
    const bare = specifier.replace(/^node:/, '');
    if (BUILTINS.has(bare)) return bare;
    if (!specifier.startsWith('.')) return specifier;
    const from = path.relative(cwd, path.dirname(sf.fileName)).replace(/\\/g, '/');
    return path.posix.normalize(path.posix.join(from, specifier)).replace(/\.(?:[cm]?[jt]sx?)$/, '').replace(/\/index$/, '');
}

/** Name path of a named declaration: `HttpDeps.fetch`, `Client.send`, `load`. */
function qualifiedName(decl: ts.Declaration): string {
    const names: string[] = [];
    for (let node: ts.Node | undefined = decl; node && !ts.isSourceFile(node); node = node.parent) {
        const name = declarationName(node);
        if (name) names.unshift(name);
    }
    return names.join('.') || '<anonymous>';
}

const NAMED_DECLARATIONS = new Set([
    ts.SyntaxKind.VariableDeclaration, ts.SyntaxKind.FunctionDeclaration, ts.SyntaxKind.ClassDeclaration,
    ts.SyntaxKind.InterfaceDeclaration, ts.SyntaxKind.TypeAliasDeclaration, ts.SyntaxKind.MethodDeclaration,
    ts.SyntaxKind.MethodSignature, ts.SyntaxKind.PropertySignature, ts.SyntaxKind.PropertyDeclaration,
    ts.SyntaxKind.ModuleDeclaration, ts.SyntaxKind.PropertyAssignment,
]);

function declarationName(node: ts.Node): string | undefined {
    if (!NAMED_DECLARATIONS.has(node.kind)) return undefined;
    const name = (node as { name?: ts.PropertyName | ts.BindingName }).name;
    if (!name || ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) return undefined;
    return propertyNameText(name);
}

/** A function-like node with a name: declared, a method, or assigned to a variable or property. */
export function functionName(fn: ts.Node): string | undefined {
    if (!isFunctionLike(fn)) return undefined;
    if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name) return propertyNameText(fn.name);
    const parent = fn.parent;
    if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
    if (ts.isPropertyAssignment(parent)) return propertyNameText(parent.name);
    return undefined;
}

/** `outer>inner` path of the named functions around `node`, or `<module>` at the top level. */
export function functionKeyOf(node: ts.Node): string {
    const names: string[] = [];
    for (let current: ts.Node | undefined = node; current && !ts.isSourceFile(current); current = current.parent) {
        const name = functionName(current);
        if (!name) continue;
        const owner = ts.isMethodDeclaration(current) && ts.isClassLike(current.parent) ? current.parent.name?.text : undefined;
        names.unshift(owner ? `${owner}.${name}` : name);
    }
    return names.join('>') || '<module>';
}
