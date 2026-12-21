/**
 * Turns a learned rule (data) into a semantic rule the engine runs.
 */
import path from 'path';
import ts from 'typescript';
import { endLineOf, forEachNode, lineOf, relativeFile, snippet, unwrap } from '../ast.js';
import type { RuleContext, SemanticFinding, SemanticRule } from '../types.js';
import { guardsOf, mentionsName, namesIn, optionState, propertiesNamed } from './conditions.js';
import { calleeKey, calleeNameOf, calleeTextOf, functionKeyOf, invocationArgs, isInvocation, isLegacyDeclarationKey, legacyDeclarationKey, type Invocation } from './identity.js';
import { isLiteral } from './extract.js';
import type { LearnedPattern, LearnedRule } from './types.js';

export const LEARNED_PREFIX = 'learned/';

export interface CompileOptions {
    /**
     * Count an option whose value cannot be read (a parameter, a call result, an unresolved spread) as missing. Only
     * for validating a rule on the fix itself, where the fix is the evidence: it added the option to that very call.
     */
    unknownIsUnset?: boolean;
}

export function compileLearnedRule(rule: LearnedRule, options: CompileOptions = {}): SemanticRule {
    const id = `${LEARNED_PREFIX}${rule.id}`;
    // A regression guard watches the one call the fix changed: there the fix already showed the option must be explicit.
    const unknownIsUnset = options.unknownIsUnset === true || rule.pattern.scope !== undefined;
    return {
        id,
        check(ctx: RuleContext): SemanticFinding[] {
            const findings: SemanticFinding[] = [];
            const file = relativeFile(ctx.cwd, ctx.sourceFile);
            if (rule.pattern.scope && rule.pattern.scope.file !== file) return findings;
            if (!isWithin(file, rule.within)) return findings;
            forEachNode(ctx.sourceFile, (node) => {
                if (!isInvocation(node)) return;
                const match = matchesCall(ctx, rule.pattern, node);
                if (!match) return;
                const at = violation(ctx, rule.pattern, node, unknownIsUnset, match === 'family');
                if (!at) return;
                const fn = functionKeyOf(node);
                findings.push({
                    rule: id,
                    severity: rule.severity,
                    provenance: 'traditional',
                    file,
                    line: lineOf(at),
                    // The whole call: an option deleted from inside it is a change to this line.
                    endLine: endLineOf(node),
                    message: rule.message,
                    hint: `Learned from ${describeSource(rule)}. Apply the same fix here, or delete .rigour/rules/${rule.id}.json if the rule no longer holds.`,
                    evidence: [`${file}:${lineOf(node)} ${snippet(node)}`],
                    // A learned rule proved itself on one fix: it advises until a person makes it block.
                    certainty: rule.blocking ? 'proven' : 'likely',
                    key: `${id}\u0000${fn}\u0000${snippet(node).replace(/\s+/g, ' ')}`,
                });
            });
            return findings;
        },
    };
}

/** Whether a repository-relative file is inside a rule's folder; no folder (or `.`) is the whole repository. */
function isWithin(file: string, within: string | undefined): boolean {
    const dir = normalizeWithin(within);
    return dir === undefined || file === dir || file.startsWith(`${dir}/`);
}

/** A rule folder as stored: repository-relative, forward slashes, no `./` or trailing slash; undefined for the whole repository. */
export function normalizeWithin(within: string | undefined): string | undefined {
    const dir = path.posix.normalize((within ?? '').replace(/\\/g, '/') || '.').replace(/\/+$/, '');
    return dir === '.' || dir === '' ? undefined : dir;
}

/**
 * Whether a call is one the rule is about: `exact` for the callee the fix changed, `family` for a sibling that takes
 * the same options (an option rule only), false otherwise.
 */
function matchesCall(ctx: RuleContext, pattern: LearnedPattern, call: Invocation): 'exact' | 'family' | false {
    if (pattern.scope && functionKeyOf(call) !== pattern.scope.fn) return false;
    // A callee that resolves to nothing (or no longer to the fixed declaration) is not the API the fix was about:
    // the rule stays silent rather than falling back to the bare name.
    const found = calleeKey(ctx.checker, ctx.cwd, call, pattern.callee.level);
    if (found === undefined) return false;
    if (found === pattern.callee.key) return 'exact';
    if (pattern.callee.level !== 'declaration' && pattern.callee.level !== 'import') return false;
    // A rule saved before declaration keys named the library's package (`lib:index.d.ts#request`) is matched in that
    // form, so it keeps working: as wide as it always was, never wider.
    const key = pattern.callee.level === 'declaration' && isLegacyDeclarationKey(pattern.callee.key) ? legacyDeclarationKey(found) : found;
    if (key === pattern.callee.key) return 'exact';
    // `exec`, `execSync`, `spawn` and the rest of child_process take the same options: one fix teaches them all.
    return pattern.template === 'require-option' && optionFamily(key) === optionFamily(pattern.callee.key) ? 'family' : false;
}

const CHILD_PROCESS = /^(?:lib:(?:@types\/)?node\/child_process\.d\.ts|child_process)#(?:exec|execFile|spawn|fork)(?:Sync)?$/;

/**
 * Callees that take the same options object: Node's process spawners (`child_process`, declared or imported), and a
 * function with its `Sync` twin (`readFile`, `readFileSync`).
 */
function optionFamily(key: string): string {
    if (CHILD_PROCESS.test(key)) return 'child_process#spawn';
    return key.replace(/Sync$/, '');
}

/** The node that breaks the rule in `call`, or undefined when the call complies. */
function violation(ctx: RuleContext, pattern: LearnedPattern, call: Invocation, unknownIsUnset: boolean, family = false): ts.Node | undefined {
    const args = invocationArgs(call);
    // The replacement's own body may call the old callee: that is how it wraps it, not the bug.
    if (pattern.template === 'prefer-callee') return functionKeyOf(call).split('>').some(fn => fn.split('.').pop() === pattern.replacement.split('.').pop()) ? undefined : call;
    if (pattern.template === 'require-wrapper') {
        const arg = args[pattern.argIndex];
        if (!arg || isLiteral(unwrap(arg)) || ts.isSpreadElement(arg)) return undefined;
        return isWrappedIn(unwrap(arg), pattern.wrapper) ? undefined : arg;
    }
    if (pattern.template === 'require-option') {
        // A sibling may take its options at another position (`spawn(cmd, args, options)`): its last object argument.
        const found = family ? optionsIndex(args) : pattern.argIndex;
        if (found === 'none') return call;
        // An argument that may hold the options but cannot be read (a call result, a condition) is not a missing one.
        if (found === 'unknown') return unknownIsUnset ? call : undefined;
        const argIndex = found;
        if (!parameterAccepts(ctx.checker, call, argIndex, pattern.property)) return undefined;
        const state = optionState(ctx.checker, args[argIndex], pattern.property);
        return state === 'unset' || (state === 'unknown' && unknownIsUnset) ? call : undefined;
    }
    for (const prop of args.flatMap(arg => propertiesNamed(arg, pattern.property))) {
        const applies = !pattern.appliesWhenArgsMention || args.some(arg => mentionsName(arg, pattern.guard, prop));
        if (applies && !namesIn(guardsOf(prop, call)).includes(pattern.guard)) return prop;
    }
    return undefined;
}

/**
 * Where a sibling's options are: the index of its last argument that is an object literal or a variable; `unknown`
 * when the last argument that could hold them cannot be read (a call result, a condition, a spread); `none` when no
 * argument after the first could (only strings, numbers, arrays and callbacks).
 */
function optionsIndex(args: readonly ts.Expression[]): number | 'none' | 'unknown' {
    for (let i = args.length - 1; i > 0; i--) {
        const arg = unwrap(args[i]);
        if (ts.isObjectLiteralExpression(arg) || ts.isIdentifier(arg) || ts.isPropertyAccessExpression(arg)) return i;
        if (isLiteral(arg) || ts.isArrayLiteralExpression(arg) || ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)
            || ts.isTemplateExpression(arg)) continue;
        return 'unknown';
    }
    return 'none';
}

/** Whether `expr` is a call to `wrapper` (by its text, or by its last name: `normalizePath`, `utils.normalizePath`). */
function isWrappedIn(expr: ts.Expression, wrapper: string): boolean {
    if (!isInvocation(expr)) return false;
    const last = (text: string) => text.split('.').pop();
    return calleeTextOf(expr) === wrapper || calleeNameOf(expr) === last(wrapper);
}

/**
 * Whether the callee's parameter can still take `property`. When the signature resolves to an object type that
 * has no such member and no index signature, the option was renamed or removed since the fix: the rule is stale
 * there and says nothing. An unresolved signature, `any` or a non-object type keeps the rule's say.
 */
function parameterAccepts(checker: ts.TypeChecker, call: Invocation, argIndex: number, property: string): boolean {
    const signature = checker.getResolvedSignature(call);
    const param = signature?.getParameters()[argIndex];
    if (!param) return true;
    const declaration = param.valueDeclaration;
    if (!declaration) return true;
    let type = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(param, declaration));
    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)) return true;
    const parts = type.isUnion() ? type.types : [type];
    const objects = parts.filter(t => t.flags & ts.TypeFlags.Object);
    if (objects.length === 0) return true;
    return objects.some(t => {
        type = checker.getApparentType(t);
        if (checker.getIndexInfosOfType(type).length > 0) return true;
        return checker.getPropertyOfType(type, property) !== undefined
            || type.getProperties().some(p => p.name.toLowerCase() === property.toLowerCase());
    });
}

function describeSource(rule: LearnedRule): string {
    const where = `${rule.source.file} (${rule.source.function})`;
    return rule.source.commit ? `fix ${rule.source.commit.slice(0, 8)} in ${where}` : `a fix in ${where}`;
}
