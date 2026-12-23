/**
 * The pre-PR review without a model key: Rigour picks the risky changed
 * functions and says what to check; the developer (or their agent) checks
 * and acknowledges them. `review-export` writes the shareable ledger that
 * lets the PR bot skip what was already reviewed.
 */
import chalk from 'chalk';
import { acknowledgeReview, buildReviewTask, diffFromGit, gitSourceProblem, exportReviewed, exportReviewState, importReviewState, parseReviewState, type ReviewTask } from '@rigour-labs/core';
import fs from 'fs';
import path from 'path';
import { loadConfig, UsageError } from './review-config.js';

export interface ReviewTaskOptions {
    base?: string;
    json?: boolean;
    config?: string;
}

export async function reviewTaskCommand(cwd: string, options: ReviewTaskOptions = {}): Promise<void> {
    const problem = gitSourceProblem(cwd, { base: options.base, command: 'rigour review-task' });
    if (problem) throw new UsageError(problem);
    const config = await loadConfig(cwd, options);
    const diff = diffFromGit(cwd, options.base ? { mode: 'base', base: options.base } : { mode: 'working' });
    const task = buildReviewTask(cwd, diff, config.gates.deep?.router, config.gates.deep?.review_lessons, config.gates.deep?.repo_rules);
    if (options.json) {
        console.log(JSON.stringify({ items: task.items, already_reviewed: task.alreadyReviewed, team_lessons: task.lessons, repo_rules: task.rules, instructions: task.instructions }, null, 2));
        return;
    }
    printTask(task);
}

export function printTask(task: ReviewTask): void {
    if (task.items.length === 0) {
        console.log(chalk.green(`✔ No risky changed function waiting for review${task.alreadyReviewed ? ` (${task.alreadyReviewed} already reviewed)` : ''}.`));
        return;
    }
    console.log(chalk.bold(`\n${task.items.length} risky changed function(s) to review before the PR:\n`));
    for (const item of task.items) {
        console.log(`  ${chalk.yellow(`${item.file}:${item.start}`)} ${chalk.bold(item.function)}`);
        for (const question of item.questions) console.log(chalk.dim(`    - ${question}`));
    }
    if (task.rules.length) {
        console.log(chalk.bold('\n  Repository rules that apply:'));
        for (const rule of task.rules) console.log(chalk.dim(`    - [${rule.source}] ${rule.text}`));
    }
    const [asked, habits] = [task.lessons.filter(l => !l.habit), task.lessons.filter(l => l.habit)];
    if (asked.length) {
        console.log(chalk.bold('\n  Your team asked for these in past reviews:'));
        for (const lesson of asked) console.log(chalk.dim(`    - ${lesson.file}: ${lesson.text} (PR ${lesson.prs.map(n => `#${n}`).join(', ')})`));
    }
    if (habits.length) {
        console.log(chalk.bold('\n  How your team does it (a habit, not a rule):'));
        for (const habit of habits) console.log(chalk.dim(`    - ${habit.text}`));
    }
    console.log(chalk.cyan('\n  When checked: rigour review-ack <file> <function> --verdict no_issue|fixed --note "what you checked"\n'));
}

export function reviewAckCommand(cwd: string, file: string, fn: string, options: { verdict?: string; note?: string }): void {
    const result = acknowledgeReview(cwd, { file, function: fn, verdict: options.verdict ?? '', note: options.note ?? '', reviewer: 'human' });
    if (!result.ok) {
        console.error(chalk.red(`Not recorded: ${result.error}`));
        process.exitCode = 1;
        return;
    }
    console.log(chalk.green(`✔ Recorded: ${result.entry.file} ${result.entry.function} (${result.entry.verdict})`));
}

export async function reviewExportCommand(cwd: string, options: { bundle?: string } = {}): Promise<void> {
    if (options.bundle) return exportBundle(cwd, options.bundle);
    const result = exportReviewed(cwd);
    console.log(chalk.green(`✔ Wrote ${result.path} (${result.entries} reviewed function(s); hashes and verdicts only, no code).`));
    console.log(chalk.dim('  Commit it to let the Rigour PR bot skip functions reviewed before the PR.'));
}

/** The acks and the branch's verdict as one file, for a clone that will be thrown away (core review-state.ts). */
async function exportBundle(cwd: string, file: string): Promise<void> {
    const bundle = await exportReviewState(cwd);
    fs.mkdirSync(path.dirname(path.resolve(cwd, file)), { recursive: true });
    fs.writeFileSync(path.resolve(cwd, file), JSON.stringify(bundle) + '\n');
    const verdict = bundle.reviewer ? `the verdict on ${bundle.branch} at ${bundle.reviewer.state.head.slice(0, 9)}` : 'no reviewer verdict';
    console.log(chalk.green(`✔ Wrote ${file}: ${bundle.ledger.length} ack(s) and ${verdict}, for ${bundle.branch} at ${bundle.head.slice(0, 9)}.`));
    console.log(chalk.dim('  It holds review notes and verdicts: keep it in your own cache or artifact, never in a public place.'));
}

/** `rigour review-import <file>`: what a previous run on this pull request reviewed, into this clone. */
export async function reviewImportCommand(cwd: string, file: string, options: { ifPresent?: boolean } = {}): Promise<number> {
    const at = path.resolve(cwd, file);
    if (!fs.existsSync(at)) {
        if (options.ifPresent) {
            console.log(chalk.dim(`No review state at ${file}: nothing imported (a first run on this pull request).`));
            return 0;
        }
        console.error(chalk.red(`No review state at ${file} (--if-present makes a missing file not an error).`));
        return 2;
    }
    try {
        const result = await importReviewState(cwd, parseReviewState(fs.readFileSync(at, 'utf8')));
        console.log(chalk.green(`✔ Imported ${result.acks.added} ack(s) (${result.acks.known} already here).`));
        if (result.verdict === 'imported') console.log(chalk.green('✔ Imported the reviewer\'s last verdict on this branch.'));
        if (result.verdict === 'skipped') console.log(chalk.yellow(`• The reviewer's verdict was not imported: ${result.reason}.`));
        return 0;
    } catch (error) {
        console.error(chalk.red(`Not imported: ${error instanceof Error ? error.message : String(error)}`));
        return 2;
    }
}
