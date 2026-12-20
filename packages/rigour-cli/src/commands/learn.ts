/**
 * `rigour learn`: turn a fix into a rule that catches the same bug again.
 *
 *   rigour learn <fix-commit>
 *   rigour learn --before old/http.ts --after src/http.ts
 *
 * Rules are validated before they are kept (fires before the fix, silent
 * after it, at most --max-hits places in the repository) and saved to
 * .rigour/rules/, where the semantic-bugs gate runs them. No model is used.
 * A team setup commits them; a personal one keeps them on this machine (rulesSharing).
 */
import chalk from 'chalk';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
    extractFixTrees, learnFromFix, learnFromFileChange, listResolvedFixes, removeResolvedFix, saveLearnedRule,
    LEARNED_RULES_DIR, type LearnReport, type LearnedRule,
} from '@rigour-labs/core';
import { EXIT_CONFIG_ERROR } from './exit-codes.js';
import { rulesSharing } from './learn-sharing.js';

export interface LearnOptions {
    before?: string;
    after?: string;
    maxHits?: string;
    agentFixes?: boolean;
    dryRun?: boolean;
    block?: boolean;
    within?: string;
    json?: boolean;
}

export async function learnCommand(cwd: string, commit: string | undefined, options: LearnOptions): Promise<void> {
    const problem = usageProblem(commit, options);
    if (problem) return fail(problem);
    const maxHits = options.maxHits === undefined ? undefined : Number(options.maxHits);
    const within = options.within;

    let report: LearnReport;
    let source: string;
    try {
        ({ report, source } = options.agentFixes ? await fromAgentFixes(cwd, maxHits, options.dryRun === true, within)
            : commit ? await fromCommit(cwd, commit, maxHits, within) : await fromFiles(cwd, options.before!, options.after!, maxHits, within));
    } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
    }

    if (options.block) report.learned = report.learned.map(rule => ({ ...rule, blocking: true }));
    const saved = options.dryRun ? [] : report.learned.map(rule => path.relative(cwd, saveLearnedRule(cwd, rule)));
    if (options.json) {
        console.log(JSON.stringify({ source, ...report, rejected: report.rejected.map(r => ({ ...r.edit, reason: r.reason })), saved }, null, 2));
        return;
    }
    printReport(cwd, source, report, options.dryRun === true);
}

function usageProblem(commit: string | undefined, options: LearnOptions): string | null {
    if (options.maxHits !== undefined && !/^\d+$/.test(options.maxHits)) return '--max-hits must be a whole number of 0 or more';
    if (options.within !== undefined && (path.isAbsolute(options.within) || path.posix.normalize(options.within.replace(/\\/g, '/')).split('/')[0] === '..')) {
        return '--within must be a folder inside the repository, relative to it (`.` for the whole repository)';
    }
    const sources = [!!commit, !!(options.before || options.after), !!options.agentFixes].filter(Boolean).length;
    if (sources === 0 || (!commit && !options.agentFixes && !(options.before && options.after))) return 'Give a fix commit, both --before and --after, or --agent-fixes';
    if (sources > 1) return 'Give only one of: a fix commit, --before/--after, --agent-fixes';
    return null;
}

async function fromCommit(cwd: string, commit: string, maxHits: number | undefined, within: string | undefined) {
    const trees = extractFixTrees(cwd, commit);
    try {
        // Other hits are counted in the code as it is now, the code the rule will guard, not as it was at the fix.
        const report = await learnFromFix({ ...trees, repoDir: cwd, maxHits, within });
        return { report, source: `fix ${trees.commit.slice(0, 8)} (${trees.files.length} changed file(s))` };
    } finally {
        trees.dispose();
    }
}

async function fromFiles(cwd: string, before: string, after: string, maxHits: number | undefined, within: string | undefined) {
    for (const file of [before, after]) {
        if (!fs.existsSync(path.resolve(cwd, file))) throw new Error(`${file} does not exist`);
    }
    const afterPath = path.resolve(cwd, after);
    const inside = !path.relative(cwd, afterPath).startsWith('..');
    const rel = (inside ? path.relative(cwd, afterPath) : path.basename(afterPath)).replace(/\\/g, '/');
    const report = await learnFromFileChange(cwd, rel, fs.readFileSync(path.resolve(cwd, before), 'utf8'), fs.readFileSync(afterPath, 'utf8'), maxHits, within);
    return { report, source: `${before} -> ${after}` };
}

/** Every fix agents made to a Rigour finding (captured by the review loop), learned one by one. */
async function fromAgentFixes(cwd: string, maxHits: number | undefined, dryRun: boolean, within: string | undefined) {
    const fixes = listResolvedFixes(cwd);
    const report: LearnReport = { learned: [], rejected: [], unsupported: [] };
    for (const fix of fixes) {
        const one = await learnFromFileChange(cwd, fix.file, fix.before, fix.after, maxHits, within);
        report.learned.push(...one.learned.filter(rule => !report.learned.some(r => r.id === rule.id)));
        report.rejected.push(...one.rejected);
        report.unsupported.push(...one.unsupported);
        if (!dryRun) removeResolvedFix(cwd, fix.id);
    }
    return { report, source: `${fixes.length} fix(es) agents made to Rigour findings` };
}

function printReport(cwd: string, source: string, report: LearnReport, dryRun: boolean): void {
    console.log(chalk.bold(`\nLearning from ${source}\n`));
    for (const rule of report.learned) printLearned(rule, dryRun);
    for (const group of groupRejections(report)) {
        const more = group.descriptions.length > 1 ? ` (+${group.descriptions.length - 1} similar)` : '';
        console.log(`${chalk.yellow('✖')} ${group.file} ${chalk.dim(`(${group.fn})`)}: ${group.descriptions[0]}${more}`);
        console.log(chalk.dim(`    not kept: every candidate failed; the narrowest ${group.reason}`));
    }
    for (const { file, fn } of report.unsupported) {
        console.log(chalk.dim(`· ${file} (${fn}): changed, but not in a shape rigour learn can generalise yet`));
    }
    const kept = report.learned.length;
    const summary = `${kept} rule(s) learned, ${report.rejected.length} rejected, ${report.unsupported.length} function(s) unsupported.`;
    console.log(`\n${kept > 0 ? chalk.green(summary) : summary}`);
    if (kept > 0 && !dryRun) console.log(chalk.dim(rulesSharing(cwd, path.join(LEARNED_RULES_DIR, `${report.learned[0].id}.json`))));
}

/** Rejections with the same function and reason, reported once. */
function groupRejections(report: LearnReport): Array<{ file: string; fn: string; reason: string; descriptions: string[] }> {
    const groups = new Map<string, { file: string; fn: string; reason: string; descriptions: string[] }>();
    for (const { edit, reason } of report.rejected) {
        const key = `${edit.file}\0${edit.fn}\0${reason}`;
        const group = groups.get(key) ?? { file: edit.file, fn: edit.fn, reason, descriptions: [] };
        group.descriptions.push(edit.description);
        groups.set(key, group);
    }
    return [...groups.values()];
}

function printLearned(rule: LearnedRule, dryRun: boolean): void {
    const { pattern, validation } = rule;
    const where = rule.within ? ` in ${rule.within}/ (\`--within\` widens it)` : ' in the whole repository';
    const reach = pattern.scope ? `regression guard for ${pattern.scope.fn} in ${pattern.scope.file}` : `every call matched by ${pattern.callee.level} \`${pattern.callee.key}\`${where}`;
    console.log(`${chalk.green('✔')} ${rule.id}`);
    console.log(`    ${rule.message}`);
    console.log(chalk.dim(`    applies to ${reach}`));
    console.log(chalk.dim(`    validated: fires ${validation.firesBefore}x before the fix, ${validation.firesAfter}x after; ${validation.repoHits.length} other hit(s) (max ${validation.maxHits})`));
    for (const hit of validation.repoHits) console.log(chalk.yellow(`      review: ${hit}`));
    console.log(chalk.dim(rule.blocking ? '    blocks a review and a push when it fires' : '    advises when it fires; `rigour learn --block` makes it block'));
    console.log(chalk.dim(dryRun ? '    (dry run: not saved)' : `    saved ${path.join(LEARNED_RULES_DIR, `${rule.id}.json`)}`));
}

function fail(message: string): void {
    console.error(chalk.red(`rigour learn: ${message}`));
    process.exitCode = EXIT_CONFIG_ERROR;
}
