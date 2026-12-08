/**
 * A condition an earlier guard has already settled: `if (!x.a) throw …;` (or `return`) before
 * `...(x.a ? { k } : {})` means the key is always there. Only the plain forms are read: a guard on `!c` makes `c`
 * true, a guard on `c` makes it false. A guard that mentions the condition in any other way leaves the row unknown.
 */
import ts from 'typescript';

export type Narrowed = boolean | 'unknown' | undefined;

/** What earlier guards in the enclosing function say about this condition where it is evaluated. */
export function narrowed(condition: ts.Expression): Narrowed {
    const text = squeeze(condition.getText());
    let verdict: Narrowed;
    for (const statement of precedingStatements(condition)) {
        const says = guardSays(statement, text);
        if (says === 'unknown') return 'unknown';
        verdict = says ?? verdict;
    }
    return verdict;
}

/** What one statement, when it is a guard that exits, says about the condition (squeezed); undefined when nothing. */
function guardSays(statement: ts.Statement, text: string): Narrowed {
    if (!ts.isIfStatement(statement) || statement.elseStatement || !exits(statement.thenStatement)) return undefined;
    const guard = squeeze(statement.expression.getText());
    if (!guard.includes(text)) return undefined;
    return guard === `!${text}` || guard === `!(${text})` ? true : guard === text ? false : 'unknown';
}

/** The statements before the one holding the node, in each block from the node out to its function's body. */
function precedingStatements(node: ts.Node): ts.Statement[] {
    const statements: ts.Statement[] = [];
    for (let child: ts.Node = node, parent = node.parent; parent && !ts.isSourceFile(parent); child = parent, parent = parent.parent) {
        if (ts.isBlock(parent)) statements.push(...parent.statements.slice(0, parent.statements.indexOf(child as ts.Statement)));
        if (ts.isFunctionLike(parent)) break;
    }
    return statements;
}

/** A statement that always leaves: `throw`, `return`, or a block that ends in one. */
function exits(statement: ts.Statement): boolean {
    if (ts.isThrowStatement(statement) || ts.isReturnStatement(statement)) return true;
    const last = ts.isBlock(statement) ? statement.statements[statement.statements.length - 1] : undefined;
    return !!last && exits(last);
}

function squeeze(text: string): string {
    return text.replace(/\s+/g, '');
}
