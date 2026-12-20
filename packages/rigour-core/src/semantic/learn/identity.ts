/**
 * Stable identities for calls and functions, shared by learning and scanning.
 *
 * The same identity must come out of the code before a fix, the fixed code
 * and the rest of the repository, so declaration keys are cwd-relative and
 * function keys are name paths (`Class.method`, `outer>inner`), not positions.
 */
import fs from 'fs';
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
    return calleeDeclarationOf(checker, cwd, call);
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
