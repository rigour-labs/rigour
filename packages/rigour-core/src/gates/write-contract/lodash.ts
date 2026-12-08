/** lodash's `chunk` and `groupBy`, however they are imported: `_.chunk`, `import { chunk } from 'lodash'`, `import chunk from 'lodash/chunk'`. */
import ts from 'typescript';
import { packageOf } from './functions.js';
import { unwrapExpression } from './rows.js';
import { bindingOf } from './scope.js';

const LODASH = /^lodash(-es)?(\/(chunk|groupBy))?$|^lodash\.(chunk|groupby)$/;

export function lodashHelper(callee: ts.Expression): 'chunk' | 'groupBy' | undefined {
    const node = unwrapExpression(callee);
    const root = ts.isPropertyAccessExpression(node) ? node.expression : node;
    const declaration = ts.isIdentifier(root) ? bindingOf(root)?.declaration : undefined;
    const pkg = declaration && packageOf(declaration);
    if (!declaration || !pkg || !LODASH.test(pkg)) return undefined;
    const name = importedName(node, declaration, pkg);
    return name === 'chunk' ? 'chunk' : name?.toLowerCase() === 'groupby' ? 'groupBy' : undefined;
}

function importedName(node: ts.Expression, declaration: ts.Node, pkg: string): string | undefined {
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (ts.isImportSpecifier(declaration)) return (declaration.propertyName ?? declaration.name).text;
    return pkg.split(/[/.]/).pop();
}
