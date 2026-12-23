import ts from 'typescript';

/** Whether a declaration is exported by the word `export` before it; a module's export lists are not read. */
export function isExported(node: ts.Node): boolean {
    return ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
}
