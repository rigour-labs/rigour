/** Narrow, unconditional code rules. Leave other wording and uncertain code for the reviewer. */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type { AddedLine } from '../utils/diff.js';
import type { Bans, CodeCheck } from './rule-words.js';

export interface RuleIssue extends AddedLine { fix: string }

/** A single source module is enough for TypeScript to establish whether a local declaration has any readers. */
function localProgram(file: string, text: string) {
    const options: ts.CompilerOptions = { noLib: true, noResolve: true, noUnusedLocals: true, target: ts.ScriptTarget.Latest };
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const host = ts.createCompilerHost(options);
    host.getSourceFile = name => name === file ? source : undefined;
    const program = ts.createProgram([file], options, host);
    return { program, source };
}

function bound(expr: ts.Expression) {
    if (!ts.isBinaryExpression(expr) || !ts.isNumericLiteral(expr.right)) return;
    const op = expr.operatorToken.kind;
    const lower = op === ts.SyntaxKind.GreaterThanToken || op === ts.SyntaxKind.GreaterThanEqualsToken;
    if (!lower && op !== ts.SyntaxKind.LessThanToken && op !== ts.SyntaxKind.LessThanEqualsToken) return;
    const exact = op === ts.SyntaxKind.GreaterThanEqualsToken || op === ts.SyntaxKind.LessThanEqualsToken;
    return { value: expr.left, lower, exact, limit: Number(expr.right.text) };
}

function impossible(expr: ts.Expression, checker: ts.TypeChecker): boolean {
    if (expr.kind === ts.SyntaxKind.FalseKeyword) return true;
    if (!ts.isBinaryExpression(expr) || expr.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) return false;
    const a = bound(expr.left);
    const b = bound(expr.right);
    if (!a || !b || a.lower === b.lower || a.value.getText() !== b.value.getText()) return false;
    const value = a.value;
    if (!ts.isIdentifier(value) && !(ts.isPropertyAccessExpression(value) && ts.isIdentifier(value.expression))) return false;
    if (!(checker.getTypeAtLocation(value).flags & ts.TypeFlags.NumberLike)) return false;
    if (checker.getSymbolAtLocation(value)?.declarations?.some(ts.isGetAccessorDeclaration)) return false;
    const [low, high] = a.lower ? [a, b] : [b, a];
    return low.limit > high.limit || (low.limit === high.limit && !(low.exact && high.exact));
}

function handlesError(clause: ts.CatchClause): boolean {
    const first = clause.block.statements[0];
    if (!first) return false;
    const caught = clause.variableDeclaration?.name;
    if (!caught || !ts.isIdentifier(caught)) return false;
    const isCaught = (expr: ts.Expression) => ts.isIdentifier(expr) && expr.text === caught.text;
    if (ts.isThrowStatement(first)) return isCaught(first.expression);
    if (!ts.isExpressionStatement(first) || !ts.isCallExpression(first.expression)) return false;
    const call = first.expression;
    return /^(?:console|logger)\.(?:log|error|warn|info|debug)$/.test(call.expression.getText()) && call.arguments.some(isCaught);
}

/** Only settle a direct wrapper around a named import. More complex data flow needs review. */
function checkRequiredCall(source: ts.SourceFile, lines: AddedLine[], { helper, argument }: NonNullable<Bans['requiredCall']>) {
    const incomplete = { issues: [] as RuleIssue[], complete: false };
    const imports = source.statements.filter(ts.isImportDeclaration).map(s => s.importClause)
        .filter(c => !c?.isTypeOnly).map(c => c?.namedBindings).filter(b => b && ts.isNamedImports(b));
    const imported = imports.some(b => b && ts.isNamedImports(b) && b.elements.some(e =>
        !e.isTypeOnly && e.name.text === helper && (!e.propertyName || e.propertyName.text === helper)));
    if (!imported || argument === helper) return incomplete;
    const functions = source.statements.filter(ts.isFunctionDeclaration).filter(f => f.body);
    const line = (pos: number) => source.getLineAndCharacterOfPosition(pos).line + 1;
    const touched = functions.filter(f => lines.some(l => l.line >= line(f.getStart()) && l.line <= line(f.end)));
    if (touched.length !== 1) return incomplete;
    const fn = touched[0];
    const param = fn.parameters[0];
    const statements = fn.body!.statements;
    if (fn.parameters.length !== 1 || param.name.getText() !== argument || param.initializer || param.dotDotDotToken
        || statements.length !== 1 || !ts.isReturnStatement(statements[0])) return incomplete;
    const call = statements[0].expression;
    if (!call || !ts.isCallExpression(call) || call.expression.getText() !== helper || call.questionDotToken) return incomplete;
    const at = lines.find(l => l.line >= line(call.getStart()) && l.line <= line(call.end));
    if (!at) return incomplete;
    if (call.arguments.length !== 1 || call.arguments[0].getText() !== argument) {
        return { complete: false, issues: [{ ...at, fix: 'Pass ' + argument + ' unchanged to ' + helper + '. Use `' + helper + '(' + argument + ')`.' }] };
    }
    // A good call cannot vouch for other changed expressions, including a local replacement for the helper.
    const covered = lines.every(l => !l.text.trim() || (l.line >= line(fn.getStart()) && l.line <= line(fn.end))
        || source.statements.some(s => ts.isImportDeclaration(s) && l.line >= line(s.getStart()) && l.line <= line(s.end)));
    return { issues: [], complete: covered };
}

export function inspectCode(cwd: string, file: string, lines: AddedLine[], checks: CodeCheck[], requiredCall?: Bans['requiredCall']) {
    const issues: RuleIssue[] = [];
    const incomplete = { issues, complete: false };
    if (!/\.([cm]?ts|tsx)$/.test(file) || /\.d\.ts$/.test(file)) return incomplete;
    let text: string;
    try {
        const relative = path.relative(fs.realpathSync(cwd), fs.realpathSync(path.resolve(cwd, file)));
        if (relative.startsWith('..') || path.isAbsolute(relative)) return incomplete;
        text = fs.readFileSync(path.resolve(cwd, file), 'utf8');
    } catch {
        return incomplete;
    }
    if (!lines.length) return incomplete;
    const contents = text.split(/\r?\n/);
    if (lines.some(l => contents[l.line - 1] !== l.text.replace(/\r$/, ''))) return incomplete;
    const added = new Map(lines.map(l => [l.line, l]));
    const { source, program } = localProgram(file, text);
    if (program.getSyntacticDiagnostics(source).length) return incomplete;
    if (requiredCall) return checkRequiredCall(source, lines, requiredCall);
    const unused = new Set(checks.includes('unused') ? program.getSemanticDiagnostics(source)
        .filter(d => d.code === 6133).map(d => d.start) : []);
    let complete = true;
    const lineOf = (position: number) => source.getLineAndCharacterOfPosition(position).line + 1;
    function changed(start: number, end: number) {
        const first = lineOf(start);
        const last = lineOf(end);
        return lines.find(l => l.line >= first && l.line <= last);
    }
    function visit(node: ts.Node): void {
        const local = ts.isVariableDeclaration(node) && node.initializer
            && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer));
        if (checks.includes('unused') && (local || (ts.isFunctionDeclaration(node) && node.body)) && node.name && ts.isIdentifier(node.name)) {
            const start = node.name.getStart();
            const line = added.get(lineOf(start));
            if (line && unused.has(start)) {
                issues.push({ ...line, fix: 'Remove the unused function ' + node.name.text + ' or use it where intended.' });
            } else if (line && !ts.isExternalModule(source)) complete = false;
        }
        if (checks.includes('branch') && ts.isIfStatement(node)) {
            const line = changed(node.getStart(), node.expression.end);
            if (line && impossible(node.expression, program.getTypeChecker())) {
                issues.push({ ...line, fix: 'Remove the unreachable branch or correct the conflicting condition.' });
            } else if (line) complete = false;
        }
        if (checks.includes('branch') && (ts.isConditionalExpression(node) || ts.isSwitchStatement(node) || ts.isWhileStatement(node))
            && changed(node.getStart(), node.end)) complete = false;
        if (checks.includes('catch') && ts.isCatchClause(node)) {
            const line = changed(node.getStart(), node.end);
            if (line && node.block.statements.length === 0) {
                issues.push({ ...line, fix: 'Log the caught error or rethrow it with catch (error) { throw error; }.' });
            } else if (line && !handlesError(node)) complete = false;
        }
        ts.forEachChild(node, visit);
    }
    visit(source);
    return { issues, complete };
}
