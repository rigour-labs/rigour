/**
 * Finds the edit a fix made and proposes rules that would have caught it.
 *
 * Functions are aligned by name path, calls inside them by callee text and
 * order. Four edit shapes are generalised (Getafix-style templates):
 *  - require-option: an argument gains a property (`init` -> `{ ...init, redirect: 'manual' }`);
 *  - require-guard: a property's value gains a condition (`max-age` only when `stepsAvailable`);
 *  - prefer-callee: a call keeps its arguments under another callee (`path.join(a, b)` -> `path.posix.join(a, b)`);
 *  - require-wrapper: an argument gets wrapped (`readFile(file)` -> `readFile(normalizePath(file))`).
 * Each edit yields candidates from most general (the callee's declaration) to most
 * specific (this call in this function); validation picks the first that holds.
 */
import ts from 'typescript';
import { forEachNode, isFunctionLike } from '../ast.js';
import { guardsOf, literalPropertyNames, namesIn, propertiesNamed } from './conditions.js';
import {
    calleeDeclarationOf, calleeImportOf, calleeNameOf, calleeTextOf, functionKeyOf, functionName, invocationArgs, isInvocation, type Invocation,
} from './identity.js';
import type { CalleeMatcher, LearnedPattern } from './types.js';

export interface TreeFile {
    cwd: string;
    checker: ts.TypeChecker;
    sourceFile: ts.SourceFile;
}

export interface ProposedEdit {
    file: string;
    fn: string;
    /** e.g. "deps.fetch(...) gained `redirect`". */
    description: string;
    candidates: LearnedPattern[];
}

export interface Extraction {
    edits: ProposedEdit[];
    /** Changed functions whose edit matches no template. */
    unsupported: string[];
}

export function extractEdits(file: string, before: TreeFile, after: TreeFile): Extraction {
    const beforeFns = functionTexts(before.sourceFile);
    const afterFns = functionTexts(after.sourceFile);
    const changed = [...new Set([...beforeFns.keys(), ...afterFns.keys()])]
        .filter(fn => beforeFns.get(fn) !== afterFns.get(fn));

    const beforeCalls = callsByFunction(before.sourceFile);
    const afterCalls = callsByFunction(after.sourceFile);
    const edits: ProposedEdit[] = [];
    const withEdit = new Set<string>();
    for (const [slot, afterCall] of afterCalls) {
        const beforeCall = beforeCalls.get(slot);
        if (!beforeCall || beforeCall.getText() === afterCall.getText()) continue;
        const fn = functionKeyOf(afterCall);
        const found = [
            ...optionEdits(file, fn, before, beforeCall, afterCall),
            ...guardEdits(file, fn, before, beforeCall, afterCall),
            ...wrapperEdits(file, fn, before, beforeCall, afterCall),
        ];
        if (found.length > 0) withEdit.add(fn);
        edits.push(...found);
    }
    for (const edit of calleeSwapEdits(file, before, after, changed)) {
        withEdit.add(edit.fn);
        edits.push(edit);
    }
    // A function whose only change is inside a nested function that yielded an edit is covered by it.
    const covered = (fn: string) => [...withEdit].some(key => key === fn || key.startsWith(`${fn}>`));
    return { edits, unsupported: changed.filter(fn => !covered(fn)) };
}

/** Text of each named function, keyed by name path. */
function functionTexts(sf: ts.SourceFile): Map<string, string> {
    const texts = new Map<string, string>();
    forEachNode(sf, (node) => {
        if (isFunctionLike(node) && functionName(node)) texts.set(functionKeyOf(node), node.getText(sf));
    });
    return texts;
}

/** Calls keyed by `<function>|<callee text>|<ordinal>`, so a call pairs with its counterpart. */
function callsByFunction(sf: ts.SourceFile): Map<string, Invocation> {
    const calls = new Map<string, Invocation>();
    const counts = new Map<string, number>();
    forEachNode(sf, (node) => {
        if (!isInvocation(node)) return;
        const base = `${functionKeyOf(node)}|${calleeTextOf(node)}`;
        const ordinal = counts.get(base) ?? 0;
        counts.set(base, ordinal + 1);
        calls.set(`${base}|${ordinal}`, node);
    });
    return calls;
}

function optionEdits(file: string, fn: string, before: TreeFile, beforeCall: Invocation, afterCall: Invocation): ProposedEdit[] {
    const edits: ProposedEdit[] = [];
    const afterArgs = invocationArgs(afterCall);
    afterArgs.forEach((arg, argIndex) => {
        const had = new Set(literalPropertyNames(invocationArgs(beforeCall)[argIndex]).map(n => n.toLowerCase()));
        for (const property of literalPropertyNames(arg)) {
            if (had.has(property.toLowerCase())) continue;
            const value = literalValue(arg, property);
            const candidates = calleeLevels(before, beforeCall).map(({ callee, scoped }): LearnedPattern => ({
                template: 'require-option', callee, argIndex, property, ...(value ? { value } : {}), ...(scoped ? { scope: { file, fn } } : {}),
            }));
            edits.push({ file, fn, description: `${calleeTextOf(afterCall)}(...) gained \`${property}\``, candidates });
        }
    });
    return edits;
}

function guardEdits(file: string, fn: string, before: TreeFile, beforeCall: Invocation, afterCall: Invocation): ProposedEdit[] {
    const edits: ProposedEdit[] = [];
    const seen = new Map<string, number>();
    for (const afterProp of invocationArgs(afterCall).flatMap(arg => allProperties(arg))) {
        const key = afterProp.name.getText().replace(/^['"`]|['"`]$/g, '');
        const ordinal = seen.get(key.toLowerCase()) ?? 0;
        seen.set(key.toLowerCase(), ordinal + 1);
        const beforeProp = invocationArgs(beforeCall).flatMap(arg => propertiesNamed(arg, key))[ordinal];
        if (!beforeProp) continue;
        const had = new Set(namesIn(guardsOf(beforeProp, beforeCall)));
        const guard = namesIn(guardsOf(afterProp, afterCall)).find(n => !had.has(n));
        if (!guard) continue;
        const candidates = calleeLevels(before, beforeCall).map(({ callee, scoped }): LearnedPattern => ({
            template: 'require-guard', callee, property: key, guard, appliesWhenArgsMention: !scoped, ...(scoped ? { scope: { file, fn } } : {}),
        }));
        edits.push({ file, fn, description: `\`${key}\` in ${calleeTextOf(afterCall)}(...) gained a condition on \`${guard}\``, candidates });
    }
    return edits;
}

/**
 * Calls whose callee the fix changed while their arguments stayed the same, in a changed function: one before-call
 * per argument text, the callee it lost (gone from the function, or fewer of it) and the one it gained.
 */
function calleeSwapEdits(file: string, before: TreeFile, after: TreeFile, changed: string[]): ProposedEdit[] {
    const afterSf = after.sourceFile;
    const edits: ProposedEdit[] = [];
    const beforeCalls = callsIn(before.sourceFile);
    const afterCalls = callsIn(afterSf);
    // A helper the fix wrote and switched to is a restructure (often wrapping the old call), not a rule for other code.
    const declaredBefore = declaredFunctions(before.sourceFile);
    const newHelpers = [...declaredFunctions(afterSf)].filter(name => !declaredBefore.has(name));
    for (const fn of changed) {
        const was = beforeCalls.get(fn) ?? [];
        const now = afterCalls.get(fn) ?? [];
        const count = (calls: Invocation[], callee: string) => calls.filter(c => calleeTextOf(c) === callee).length;
        const used = new Set<Invocation>();
        for (const beforeCall of was) {
            const args = argsText(beforeCall);
            if (!args) continue;
            const callee = calleeTextOf(beforeCall);
            if (count(now, callee) >= count(was, callee)) continue;
            const afterCall = now.find(c => !used.has(c) && argsText(c) === args && calleeTextOf(c) !== callee
                && count(now, calleeTextOf(c)) > count(was, calleeTextOf(c)) && ts.isNewExpression(c) === ts.isNewExpression(beforeCall));
            if (!afterCall) continue;
            used.add(afterCall);
            const replacement = calleeTextOf(afterCall);
            if (newHelpers.includes(replacement.split('.').pop() ?? replacement)) continue;
            // Only a swap between two APIs teaches something: the old callee must resolve to a declaration or an import.
            // A changed receiver (`asset.startsWith` -> `pathname.startsWith`) or a rewritten chain is a local edit.
            const [api] = calleeLevels(before, beforeCall);
            if (!api || (api.callee.level !== 'declaration' && api.callee.level !== 'import') || /[()]/.test(callee + replacement)) continue;
            // The language's own methods (`Set.add` -> `Set.get`) and the same API on another receiver are logic edits.
            if (api.callee.key.startsWith('lib:lib.')) continue;
            const [gained] = calleeLevels(after, afterCall);
            if (gained && gained.callee.level === api.callee.level && gained.callee.key === api.callee.key) continue;
            // A switch between a function and its Sync twin (`rm` -> `rmSync`) is about where the call runs, not the API.
            const last = (text: string) => text.split(/[.#]/).pop() ?? text;
            if (last(callee) !== last(replacement) && last(callee).replace(/Sync$/, '') === last(replacement).replace(/Sync$/, '')) continue;
            const candidates: LearnedPattern[] = [{ template: 'prefer-callee', callee: api.callee, replacement }];
            edits.push({ file, fn, description: `${callee}(...) became ${replacement}(...)`, candidates });
        }
    }
    return edits;
}

/** Names of the functions a file declares, at any depth. */
function declaredFunctions(sf: ts.SourceFile): Set<string> {
    const names = new Set<string>();
    forEachNode(sf, (node) => { const name = isFunctionLike(node) ? functionName(node) : undefined; if (name) names.add(name); });
    return names;
}

/** Calls of each function, in source order. */
function callsIn(sf: ts.SourceFile): Map<string, Invocation[]> {
    const calls = new Map<string, Invocation[]>();
    forEachNode(sf, (node) => {
        if (!isInvocation(node)) return;
        const fn = functionKeyOf(node);
        calls.set(fn, [...(calls.get(fn) ?? []), node]);
    });
    return calls;
}

function argsText(call: Invocation): string {
    return invocationArgs(call).map(arg => arg.getText(call.getSourceFile()).replace(/\s+/g, '')).join(',');
}

/** An argument the fix wrapped in a call: `file` -> `normalizePath(file)`. */
function wrapperEdits(file: string, fn: string, before: TreeFile, beforeCall: Invocation, afterCall: Invocation): ProposedEdit[] {
    const edits: ProposedEdit[] = [];
    const beforeArgs = invocationArgs(beforeCall);
    invocationArgs(afterCall).forEach((arg, argIndex) => {
        const was = beforeArgs[argIndex];
        if (!was || !ts.isCallExpression(arg) || ts.isCallExpression(was) && calleeTextOf(was) === calleeTextOf(arg)) return;
        const inner = arg.arguments[0];
        const text = (node: ts.Node) => node.getText(node.getSourceFile()).replace(/\s+/g, '');
        if (!inner || text(inner) !== text(was) || isLiteral(was)) return;
        const wrapper = calleeTextOf(arg);
        const candidates = calleeLevels(before, beforeCall).map(({ callee, scoped }): LearnedPattern => ({
            template: 'require-wrapper', callee, argIndex, wrapper, ...(scoped ? { scope: { file, fn } } : {}),
        }));
        edits.push({ file, fn, description: `argument ${argIndex + 1} of ${calleeTextOf(afterCall)}(...) is now wrapped in ${wrapper}()`, candidates });
    });
    return edits;
}

/** A string, number or plain template literal: a value a wrapper rarely changes the meaning of. */
export function isLiteral(node: ts.Node): boolean {
    return ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) || node.kind === ts.SyntaxKind.TrueKeyword
        || node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.NullKeyword;
}

/**
 * Callee matchers from most to least general, ending with this exact call in this function. The declaration the
 * callee resolves to comes first: two functions that share a name are different APIs. Without types, the import the
 * callee comes from; the bare name only when neither resolves, so a rule never jumps to an unrelated function by name.
 */
function calleeLevels(tree: TreeFile, call: Invocation): Array<{ callee: CalleeMatcher; scoped: boolean }> {
    const levels: Array<{ callee: CalleeMatcher; scoped: boolean }> = [];
    const declaration = calleeDeclarationOf(tree.checker, tree.cwd, call);
    // Without types, the import a callee comes from still names one API (`child_process#exec`); the bare name is last.
    const imported = declaration ? undefined : calleeImportOf(tree.cwd, call);
    if (declaration) levels.push({ callee: { level: 'declaration', key: declaration }, scoped: false });
    else if (imported) levels.push({ callee: { level: 'import', key: imported }, scoped: false });
    else {
        const name = calleeNameOf(call);
        if (name) levels.push({ callee: { level: 'name', key: name }, scoped: false });
    }
    const text = calleeTextOf(call);
    levels.push({ callee: { level: 'text', key: text }, scoped: false });
    levels.push({ callee: { level: 'text', key: text }, scoped: true });
    return levels;
}

function allProperties(root: ts.Node): ts.PropertyAssignment[] {
    const found: ts.PropertyAssignment[] = [];
    forEachNode(root, (node) => { if (ts.isPropertyAssignment(node)) found.push(node); });
    return found;
}

function literalValue(arg: ts.Expression, property: string): string | undefined {
    const prop = propertiesNamed(arg, property)[0];
    return prop && ts.isStringLiteralLike(prop.initializer) ? prop.initializer.text : undefined;
}
