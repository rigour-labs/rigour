/**
 * `rigour learn`: from a fix (before and after trees) to validated rules.
 *
 * For each supported edit, candidates are tried from most general to most
 * specific. The first one that fires on the code before the fix, is silent on
 * the fixed code, and fires on at most `maxHits` places in the repository as it
 * was at the fix is kept. Nothing is kept on a guess: an edit whose candidates
 * all fail is reported with the reason the most specific one failed. Where the
 * kept rules fire in today's checkout is listed to review, apart.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { analyzeFiles } from '../engine.js';
import { NOT_SOURCE, sourceFiles } from './source-files.js';
import { programBatches, loadProjectConfig } from '../program.js';
import { compileLearnedRule, LEARNED_PREFIX, normalizeWithin } from './compile.js';
import { extractEdits, type ProposedEdit, type TreeFile } from './extract.js';
import { endLineOf, forEachNode, lineOf } from '../ast.js';
import { functionKeyOf, isInvocation, legacyDeclarationKey } from './identity.js';
import type { LearnedPattern, LearnedRule } from './types.js';
import { scratchDir } from '../../utils/scratch-dir.js';

export interface LearnInput {
    beforeDir: string;
    afterDir: string;
    /**
     * The repository as it was at the fix (for a commit, the tree after it): other hits are counted here, as at fix
     * time, so code written since never narrows or rejects a rule; a rule's default folder is found here too.
     */
    repoDir: string;
    /** The checkout as it is today, when it is not `repoDir`: each kept rule's hits here are listed to review now, never used to reject it. */
    currentDir?: string;
    /** Changed files, relative to both trees. */
    files: string[];
    commit?: string;
    maxHits?: number;
    /**
     * The folder the rules apply to, repository-relative (`.` for the whole repository). Default: the whole repository
     * for a call matched by the declaration it resolves to (a function of this repository, or a library member such as
     * `RolldownBuild.write`) when that holds at the fix, else the package where the fix happened (see `defaultWithin`).
     */
    within?: string;
}

export interface Rejection {
    edit: ProposedEdit;
    reason: string;
}

export interface LearnReport {
    learned: LearnedRule[];
    rejected: Rejection[];
    unsupported: Array<{ file: string; fn: string }>;
    /** Per kept rule id, where it fires in today's checkout (`currentDir`): places to review now. */
    openNow?: Record<string, string[]>;
}

const DEFAULT_MAX_HITS = 3;
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;

export async function learnFromFix(input: LearnInput): Promise<LearnReport> {
    const maxHits = input.maxHits ?? DEFAULT_MAX_HITS;
    const files = input.files.filter(f => SOURCE.test(f) && !NOT_SOURCE.test(f));
    const report: LearnReport = { learned: [], rejected: [], unsupported: [] };
    const edits: ProposedEdit[] = [];
    for (const file of files) {
        const extraction = extractEdits(file, openTree(input.beforeDir, file), openTree(input.afterDir, file));
        edits.push(...extraction.edits);
        report.unsupported.push(...extraction.unsupported.map(fn => ({ file, fn })));
    }
    if (edits.length === 0) return report;

    const candidates = edits.flatMap(edit => edit.candidates.flatMap(pattern => foldersFor(input, pattern, edit.file).map(within => toRule(edit, pattern, input.commit, maxHits, within))));
    const repoFiles = await sourceFiles(input.repoDir);
    const counts = countFindings(input, candidates, files, repoFiles);
    const seen = new Set<string>();
    for (const edit of edits) {
        const tried = candidates.filter(rule => rule.source.file === edit.file && rule.source.function === edit.fn && edit.candidates.includes(rule.pattern));
        const kept = tried.find(rule => failure(counts.get(rule.id)!, maxHits) === null);
        if (kept && !seen.has(kept.id)) {
            seen.add(kept.id);
            const { before, after, hits } = counts.get(kept.id)!;
            report.learned.push({ ...kept, validation: { firesBefore: before, firesAfter: after, maxHits, repoHits: hits } });
        } else if (!kept) {
            report.rejected.push({ edit, reason: failure(counts.get(tried[tried.length - 1].id)!, maxHits) ?? 'no candidate' });
        }
    }
    if (input.currentDir && report.learned.length > 0) report.openNow = await hitsIn(input.currentDir, report.learned);
    return report;
}

/**
 * The folders a candidate is tried in, widest first. `--within` decides when given. A call matched by its declaration
 * or by the import it comes from is the same API wherever it is called, so it is tried for the whole repository first,
 * then for the package; a call matched by name or text only for the package where the fix happened.
 */
function foldersFor(input: LearnInput, pattern: LearnedPattern, file: string): Array<string | undefined> {
    if (input.within !== undefined) return [normalizeWithin(input.within)];
    const pkg = defaultWithin(input.repoDir, file);
    const api = (pattern.callee.level === 'declaration' && identifiesApi(pattern.callee.key)) || pattern.callee.level === 'import';
    if (pattern.scope || !api) return [pkg];
    return pkg === undefined ? [undefined] : [undefined, pkg];
}

/**
 * Whether a declaration key names one API: any declaration in this repository, and a library member qualified by its
 * owner (`lib:rolldown.d.ts#RolldownBuild.write`). A library's bare export (`lib:index.d.ts#default`) could be any
 * package's, so its rule stays in the package.
 */
function identifiesApi(key: string): boolean {
    return !key.startsWith('lib:') || /#[^#]+\.[^#]+$/.test(key);
}

/** Where each rule fires in a checkout, as `file:line`, by rule id. */
async function hitsIn(dir: string, rules: LearnedRule[]): Promise<Record<string, string[]>> {
    const compiled = rules.map(rule => compileLearnedRule(rule));
    const findings = analyzeFiles(dir, await sourceFiles(dir), { rules: compiled });
    return Object.fromEntries(rules.map(rule => [rule.id, [...new Set(findings.filter(f => f.rule === `${LEARNED_PREFIX}${rule.id}`).map(f => `${f.file}:${f.line}`))]]));
}

/** Learn from one file's before and after (e.g. an agent's fix, just made), validated against the repository at `repoDir`. */
export async function learnFromFileChange(repoDir: string, file: string, before: string, after: string, maxHits?: number, within?: string): Promise<LearnReport> {
    const scratch = scratchDir('rigour-learn-');
    const root = scratch.dir;
    try {
        const place = (tree: string, content: string) => {
            const target = path.join(root, tree, file);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, content);
            return path.join(root, tree);
        };
        return await learnFromFix({ beforeDir: place('before', before), afterDir: place('after', after), repoDir, files: [file], maxHits, within });
    } finally {
        scratch.remove();
    }
}

function openTree(cwd: string, file: string): TreeFile {
    const root = path.join(cwd, file);
    const [program] = [...programBatches([root], loadProjectConfig(cwd).options)];
    const sourceFile = program.getSourceFile(root);
    if (!sourceFile) throw new Error(`Cannot parse ${file} in ${cwd}`);
    return { cwd, checker: program.getTypeChecker(), sourceFile };
}

interface Counts { before: number; after: number; hits: string[] }

/**
 * How often each candidate fires: before the fix, after it, and elsewhere. "After" counts only
 * the function that was fixed: an unfixed copy of the bug next to it in the same file is
 * another place the rule should find (listed with the repository hits), not a sign the rule
 * is wrong about the fix.
 *
 * On the fix itself an option the engine cannot read counts as missing: the fix added it to that
 * very call, so an `init` passed through before the fix was the bug. Everywhere else the rule runs
 * as it will in a review, where an option it cannot read is never reported.
 */
function countFindings(input: LearnInput, rules: LearnedRule[], files: string[], repoFiles: string[]): Map<string, Counts> {
    const atFixRules = rules.map(rule => compileLearnedRule(rule, { unknownIsUnset: true }));
    const reviewRules = rules.map(rule => compileLearnedRule(rule));
    const tally = (dir: string, scan: string[], compiled: typeof reviewRules) => analyzeFiles(dir, scan, { rules: compiled });
    const byRule = (findings: ReturnType<typeof tally>, id: string) => findings.filter(f => f.rule === `${LEARNED_PREFIX}${id}`);
    const beforeAtFix = tally(input.beforeDir, files, atFixRules);
    const beforeAsReviewed = tally(input.beforeDir, files, reviewRules);
    const after = tally(input.afterDir, files, atFixRules);
    const afterAsReviewed = tally(input.afterDir, files, reviewRules);
    const repo = tally(input.repoDir, repoFiles, reviewRules);
    const beforeKeyAt = functionKeysAt(input.beforeDir, files);
    const afterKeyAt = functionKeysAt(input.afterDir, files);
    const isAtFix = (keyAt: typeof afterKeyAt, rule: LearnedRule, f: { file: string; line: number }) => f.file === rule.source.file && keyAt(f.file, f.line) === rule.source.function;
    const where = (f: { file: string; line: number }) => `${f.file}:${f.line}`;
    return new Map(rules.map(rule => {
        const before = new Set([...byRule(beforeAsReviewed, rule.id), ...byRule(beforeAtFix, rule.id).filter(f => isAtFix(beforeKeyAt, rule, f))].map(where));
        const atFix = byRule(after, rule.id).filter(f => isAtFix(afterKeyAt, rule, f));
        const besideFix = byRule(afterAsReviewed, rule.id).filter(f => !isAtFix(afterKeyAt, rule, f)).map(where);
        const elsewhere = byRule(repo, rule.id).map(where);
        return [rule.id, { before: before.size, after: atFix.length, hits: [...new Set([...besideFix, ...elsewhere])] }];
    }));
}

/** The key of the function enclosing a call on a given line of a changed file (the same key rules are scoped by). */
function functionKeysAt(dir: string, files: string[]): (file: string, line: number) => string | undefined {
    const keys = new Map<string, Map<number, string>>();
    return (file, line) => {
        if (!keys.has(file)) {
            const byLine = new Map<number, string>();
            try {
                forEachNode(openTree(dir, file).sourceFile, node => {
                    // Every line a call spans: a finding can point inside the call, not at its first line.
                    if (!isInvocation(node)) return;
                    for (let line = lineOf(node); line <= endLineOf(node); line++) if (!byLine.has(line)) byLine.set(line, functionKeyOf(node));
                });
            } catch {
                // An unparseable file attributes nothing to the fix.
            }
            keys.set(file, byLine);
        }
        return files.includes(file) ? keys.get(file)!.get(line) : undefined;
    };
}

function failure(counts: Counts, maxHits: number): string | null {
    if (counts.before === 0) return 'does not fire on the code before the fix';
    if (counts.after > 0) return `still fires ${counts.after} time(s) on the fixed code`;
    if (counts.hits.length > maxHits) return `fires on ${counts.hits.length} places in the repository (max ${maxHits})`;
    return null;
}

/**
 * The package of a fix in `file`, the folder a rule matched by name or text applies to by default: the nearest folder
 * above it with a package.json, short of the repository root; in a single-package repository, the file's top-level
 * folder (`src`); undefined (the whole repository) for a file at the root.
 */
function defaultWithin(repoDir: string, file: string): string | undefined {
    const dirs = file.replace(/\\/g, '/').split('/').slice(0, -1);
    for (let depth = dirs.length; depth > 0; depth--) {
        const dir = dirs.slice(0, depth).join('/');
        if (fs.existsSync(path.join(repoDir, dir, 'package.json'))) return dir;
    }
    return dirs[0];
}

function toRule(edit: ProposedEdit, pattern: LearnedPattern, commit: string | undefined, maxHits: number, within: string | undefined): LearnedRule {
    return {
        id: ruleId(pattern, within),
        version: 1,
        pattern,
        message: messageFor(pattern, edit.file),
        severity: 'medium',
        ...(within ? { within } : {}),
        source: { ...(commit ? { commit } : {}), file: edit.file, function: edit.fn },
        validation: { firesBefore: 0, firesAfter: 0, maxHits, repoHits: [] },
    };
}

function messageFor(pattern: LearnedPattern, file: string): string {
    const callee = (pattern.callee.key.split('#').pop() ?? pattern.callee.key).split('.').pop();
    if (pattern.template === 'prefer-callee') return `${callee}() here may need to be ${pattern.replacement}(); a fix in ${file} made that change to a call with the same arguments.`;
    if (pattern.template === 'require-wrapper') return `Argument ${pattern.argIndex + 1} of ${callee}() is not wrapped in ${pattern.wrapper}(); a fix in ${file} added that wrapper to the same call.`;
    if (pattern.template === 'require-option') {
        const value = pattern.value ? ` (e.g. '${pattern.value}')` : '';
        return `${callee}() is missing \`${pattern.property}\`${value}; a fix in ${file} added it to the same call.`;
    }
    return `\`${pattern.property}\` in ${callee}() is not conditional on \`${pattern.guard}\`; a fix in ${file} added that condition.`;
}

/**
 * Stable for the same pattern and folder: the same rule learned for two packages is two rules, not one overwriting the
 * other. A library declaration's key goes into the id in the form it had before keys named the package, so learning a
 * fix again rewrites the rule it learned then instead of adding a second rule that fires on the same calls.
 */
function ruleId(pattern: LearnedPattern, within: string | undefined): string {
    const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);
    const hashed = pattern.callee.level === 'declaration' ? { ...pattern, callee: { ...pattern.callee, key: legacyDeclarationKey(pattern.callee.key) } } : pattern;
    const hash = crypto.createHash('sha256').update(JSON.stringify(hashed) + (within ? `\u0000${within}` : '')).digest('hex').slice(0, 8);
    return `${pattern.template}-${slug(patternSubject(pattern))}-${hash}`;
}

/** What a rule is about, for its id and for searching a repository's history: the option, wrapper or new callee. */
export function patternSubject(pattern: LearnedPattern): string {
    if (pattern.template === 'prefer-callee') return pattern.replacement;
    if (pattern.template === 'require-wrapper') return pattern.wrapper;
    return pattern.property;
}
