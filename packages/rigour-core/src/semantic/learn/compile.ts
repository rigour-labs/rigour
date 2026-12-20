/**
 * Turns a learned rule (data) into a semantic rule the engine runs.
 */
import path from 'path';
import ts from 'typescript';
import { endLineOf, forEachNode, lineOf, relativeFile, snippet } from '../ast.js';
import type { RuleContext, SemanticFinding, SemanticRule } from '../types.js';
import { guardsOf, mentionsName, namesIn, optionState, propertiesNamed } from './conditions.js';
import { calleeKey, functionKeyOf, invocationArgs, isInvocation, isLegacyDeclarationKey, legacyDeclarationKey, type Invocation } from './identity.js';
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
                if (!isInvocation(node) || !matchesCall(ctx, rule.pattern, node)) return;
                const at = violation(ctx, rule.pattern, node, unknownIsUnset);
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

function matchesCall(ctx: RuleContext, pattern: LearnedPattern, call: Invocation): boolean {
    if (pattern.scope && functionKeyOf(call) !== pattern.scope.fn) return false;
    // A callee that resolves to nothing (or no longer to the fixed declaration) is not the API the fix was about:
    // the rule stays silent rather than falling back to the bare name.
    const found = calleeKey(ctx.checker, ctx.cwd, call, pattern.callee.level);
    if (found === undefined) return false;
    if (found === pattern.callee.key) return true;
    if (pattern.callee.level !== 'declaration') return false;
    // A rule saved before declaration keys named the library's package (`lib:index.d.ts#request`) is matched in that
    // form, so it keeps working: as wide as it always was, never wider.
    const key = isLegacyDeclarationKey(pattern.callee.key) ? legacyDeclarationKey(found) : found;
    // `exec` and `execSync` from the same module take the same options: one fix teaches both.
    return key === pattern.callee.key || syncFamily(key) === syncFamily(pattern.callee.key);
}

/** A declaration key with a trailing `Sync` dropped from its last name: `lib:node/child_process.d.ts#exec`. */
function syncFamily(key: string): string {
    return key.replace(/Sync$/, '');
}

/** The node that breaks the rule in `call`, or undefined when the call complies. */
function violation(ctx: RuleContext, pattern: LearnedPattern, call: Invocation, unknownIsUnset: boolean): ts.Node | undefined {
    const args = invocationArgs(call);
    if (pattern.template === 'require-option') {
        if (!parameterAccepts(ctx.checker, call, pattern.argIndex, pattern.property)) return undefined;
        const state = optionState(ctx.checker, args[pattern.argIndex], pattern.property);
        return state === 'unset' || (state === 'unknown' && unknownIsUnset) ? call : undefined;
    }
    for (const prop of args.flatMap(arg => propertiesNamed(arg, pattern.property))) {
        const applies = !pattern.appliesWhenArgsMention || args.some(arg => mentionsName(arg, pattern.guard, prop));
        if (applies && !namesIn(guardsOf(prop, call)).includes(pattern.guard)) return prop;
    }
    return undefined;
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
