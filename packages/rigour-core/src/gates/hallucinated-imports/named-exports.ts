/**
 * Named imports from the repository's own modules: `import { notThere } from './util.js'` where `./util.js` exists
 * but exports no `notThere`. Only a module whose exports can be listed whole is judged: ES module syntax, its
 * `export * from` chains followed through relative paths, JSDoc typedefs in a JavaScript file (TypeScript lets those
 * be imported) and a `.d.ts` beside it. A module that may export more than its syntax shows (CommonJS `exports`,
 * `export =`, `declare module`, a star export of a package or of a file that cannot be read) is never judged.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export interface NamedImport {
    importPath: string;
    line: number;
    /** The names as the module exports them (`a` in `import { a as b }`). */
    names: string[];
}

/** The named imports and re-exports of a file: `import { a, type B } from './x'`, `export { c } from './y'`. */
export function namedImports(content: string, file: string): NamedImport[] {
    const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
    const found: NamedImport[] = [];
    for (const statement of source.statements) {
        let names: string[] = [];
        let specifier: ts.Expression | undefined;
        if (ts.isImportDeclaration(statement)) {
            specifier = statement.moduleSpecifier;
            const bindings = statement.importClause?.namedBindings;
            if (bindings && ts.isNamedImports(bindings)) names = bindings.elements.map(e => (e.propertyName ?? e.name).text);
        } else if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
            specifier = statement.moduleSpecifier;
            names = statement.exportClause.elements.map(e => (e.propertyName ?? e.name).text);
        }
        if (!specifier || !ts.isStringLiteral(specifier) || names.length === 0) continue;
        found.push({ importPath: specifier.text, line: source.getLineAndCharacterOfPosition(statement.getStart(source)).line + 1, names });
    }
    return found;
}

/** A module the comparison can read: ES module source or declarations, not a component or data file. */
const READABLE = /\.(?:[cm]?[jt]sx?|d\.[cm]?ts)$/;
/** How deep `export * from` chains are followed. */
const MAX_DEPTH = 8;

/**
 * Every name a repository module exports, or undefined when that cannot be known whole. `resolve` turns a relative
 * specifier in `file` into a repository file, or undefined.
 */
export function exportsOf(cwd: string, file: string, resolve: (from: string, specifier: string) => string | undefined, depth = 0, seen = new Set<string>()): Set<string> | undefined {
    if (!READABLE.test(file) || depth > MAX_DEPTH) return undefined;
    if (seen.has(file)) return new Set();
    seen.add(file);
    const text = read(path.join(cwd, file));
    if (text === undefined) return undefined;
    // CommonJS and TypeScript's own module forms add exports the ES syntax does not show.
    if (/\bmodule\.exports\b|(^|[^.\w$])exports\.[\w$]+\s*=|\bexport\s*=|\bdeclare\s+module\b|Object\.defineProperty\s*\(\s*exports\b/.test(text)) return undefined;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const names = new Set<string>();
    const exported = (node: ts.Node) => ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = (node: ts.Node) => ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword);
    const bindingNames = (name: ts.BindingName): string[] => ts.isIdentifier(name) ? [name.text]
        : name.elements.flatMap(e => ts.isOmittedExpression(e) ? [] : bindingNames(e.name));
    for (const statement of source.statements) {
        if (ts.isExportAssignment(statement)) {
            names.add('default');
            continue;
        }
        if (ts.isExportDeclaration(statement)) {
            const clause = statement.exportClause;
            if (clause && ts.isNamedExports(clause)) for (const element of clause.elements) names.add(element.name.text);
            else if (clause && ts.isNamespaceExport(clause)) names.add(clause.name.text);
            else {
                // `export * from './x'`: everything x exports but its default.
                const specifier = statement.moduleSpecifier;
                if (!specifier || !ts.isStringLiteral(specifier) || !specifier.text.startsWith('.')) return undefined;
                const target = resolve(file, specifier.text);
                const inner = target ? exportsOf(cwd, target, resolve, depth + 1, seen) : undefined;
                if (!inner) return undefined;
                for (const name of inner) if (name !== 'default') names.add(name);
            }
            continue;
        }
        if (!exported(statement)) continue;
        if (isDefault(statement)) names.add('default');
        if (ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations) for (const name of bindingNames(declaration.name)) names.add(name);
        } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement)
            || ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)
            || ts.isImportEqualsDeclaration(statement)) && statement.name && ts.isIdentifier(statement.name)) {
            names.add(statement.name.text);
        }
    }
    // A JavaScript file's JSDoc types can be imported by name from TypeScript and checked JavaScript.
    if (/\.[cm]?jsx?$/.test(file) && /@(?:typedef|callback)\b/.test(text)) for (const name of jsDocTypes(source)) names.add(name);
    // Types for a JavaScript module can sit beside it.
    const declarations = file.replace(/\.([cm]?)jsx?$/, '.d.$1ts');
    if (declarations !== file && fs.existsSync(path.join(cwd, declarations))) {
        const typed = exportsOf(cwd, declarations, resolve, depth + 1, seen);
        if (!typed) return undefined;
        for (const name of typed) names.add(name);
    }
    return names;
}

/** Names of the `@typedef` and `@callback` types in a JavaScript file's JSDoc, wherever the comment sits. */
function jsDocTypes(source: ts.SourceFile): string[] {
    const names: string[] = [];
    const visit = (node: ts.Node): void => {
        for (const doc of (node as { jsDoc?: ts.JSDoc[] }).jsDoc ?? []) {
            for (const tag of doc.tags ?? []) {
                if ((ts.isJSDocTypedefTag(tag) || ts.isJSDocCallbackTag(tag)) && tag.name && ts.isIdentifier(tag.name)) names.push(tag.name.text);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    visit(source.endOfFileToken);
    return names;
}

function read(file: string): string | undefined {
    try {
        if (fs.statSync(file).size > 2 * 1024 * 1024) return undefined;
        return fs.readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
}
