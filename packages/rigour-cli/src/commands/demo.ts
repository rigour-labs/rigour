/**
 * rigour demo
 *
 * The loop Rigour runs around a coding agent, on a sample project in a temporary folder: setup, the briefing before
 * the agent writes, the review of what it wrote, and the rule `rigour learn` takes from its fix, which catches the
 * same bug in the next change. Every briefing, review and learned rule shown is Rigour's own output; only the agent's
 * edits are scripted. With --repo, the same briefing and review on a clone of a real repository. The folder is removed
 * when the demo ends, fails or is interrupted, unless --keep keeps it (and says where it is).
 */
import path from 'path';
import fs from 'fs-extra';
import chalk from 'chalk';
import { execFileSync } from 'child_process';
import { defaultBaseRef, Logger, LogLevel, scratchDir } from '@rigour-labs/core';
import type { DemoOptions } from './demo-helpers.js';
export type { DemoOptions } from './demo-helpers.js';
import { pause } from './demo-helpers.js';
import { narrate, printBanner, printClosing, printCommand, printStep, simulateCodeWrite } from './demo-display.js';
import { runBriefStep, runLearnStep, runNextChangeStep, runReviewStep, runSetupStep, review } from './demo-scenarios.js';
import { scaffoldDemoProject, writeDemoFile } from './demo-scaffold.js';
import { TS_INJECTIONS, PYTHON_INJECTIONS } from './demo-injections.js';
import { briefCommand } from './brief.js';
import { enableHere } from './personal.js';
import { getCliVersion } from '../utils/cli-version.js';

/** `cwd`: where the person ran it, whose default branch the closing line names. */
export async function demoCommand(options: DemoOptions = {}, cwd = process.cwd()) {
    // The commands' own output only, as a person sees it from the CLI: no gate's progress lines.
    Logger.setLevel(LogLevel.WARN);
    printBanner(getCliVersion());
    const scratch = scratchDir('rigour-demo-');
    let failed = false;
    try {
        if (options.repo) await runRepoDemo(scratch.dir, options);
        else await runSampleDemo(scratch.dir, options);
    } catch (error: unknown) {
        console.error(chalk.red(`Demo error: ${error instanceof Error ? error.message : String(error)}`));
        failed = true;
    } finally {
        if (options.keep) console.log(chalk.dim(`\nKept in ${scratch.dir} (--keep): delete the folder when you are done with it.`));
        else scratch.remove();
    }
    if (!failed) await printClosing(options, defaultBaseRef(cwd));
}

/** Where the demo works: the folder itself when --keep keeps it, else a temporary one the demo removes. */
function whereSaid(dir: string, options: DemoOptions): string {
    return options.keep ? dir : 'a temporary folder, removed when the demo ends (--keep keeps it)';
}

async function runSampleDemo(dir: string, options: DemoOptions): Promise<void> {
    await scaffoldDemoProject(dir);
    await narrate('Rigour demo: brief a coding agent, review its change, learn from the fix.', options);
    console.log(chalk.dim(`Sample project: a small billing service with an AGENTS.md, in ${whereSaid(dir, options)}`));
    await runSetupStep(dir, options);
    await runBriefStep(dir, options);
    await runReviewStep(dir, options);
    await runLearnStep(dir, options);
    await runNextChangeStep(dir, options);
}

async function runRepoDemo(scratch: string, options: DemoOptions): Promise<void> {
    const repoUrl = options.repo!;
    if (!/^https?:\/\/[^\s;|&]+$/.test(repoUrl)) {
        console.error(chalk.red('Invalid repo URL. Use https://github.com/owner/repo format.'));
        return;
    }
    const dir = path.join(scratch, extractRepoName(repoUrl));
    await narrate(`Rigour demo on ${repoUrl}: brief an agent, then review its change.`, options);
    // No shell: the URL is one argument, so $(…), backticks and redirects in it are never run.
    execFileSync('git', ['clone', '--depth', '1', '--', repoUrl, dir], { stdio: 'pipe' });
    console.log(chalk.dim(`Cloned into ${whereSaid(dir, options)}`));

    await printStep(1, 'Setup', options);
    await printCommand('rigour setup', options);
    if (enableHere(dir)) console.log(chalk.green('✔ Switched on for this repository (a marker and .rigour/ in .git/info/exclude; nothing to commit)'));
    console.log(chalk.dim('  The demo installs no agent hooks and no push hook: it changes nothing outside the clone.'));

    const injections = await isPythonRepo(dir) ? PYTHON_INJECTIONS : TS_INJECTIONS;
    const files = injections.map(i => i.filename).join(',');
    const goal = 'Add a data loader';
    await printStep(2, 'Brief before work', options);
    await printCommand(`rigour brief "${goal}" --files ${files}`, options);
    await briefCommand(dir, goal, { files });

    await printStep(3, 'Review after the change', options);
    for (const injection of injections) {
        await narrate(`The agent ${injection.description}:`, options);
        await simulateCodeWrite(injection.filename, injection.code.split('\n'), options);
        await writeDemoFile(dir, injection.filename, injection.code);
        await pause(300, options);
    }
    const result = await review(dir, options);
    // Only what the review reported is claimed: a mistake it did not flag in this repository is said so.
    const flagged = new Set(result.findings.flatMap(finding => finding.files ?? []));
    const missed = injections.filter(injection => !flagged.has(injection.filename)).map(injection => injection.filename);
    if (missed.length) await narrate(`In this repository the review flagged nothing in ${missed.join(', ')}.`, options);
}

/** The clone's folder name: the repository's own, or `repo` where that is no plain name (`..`, empty). */
function extractRepoName(url: string): string {
    const match = url.match(/([^/]+?)(?:\.git)?$/);
    return match && /^[\w-][\w.-]*$/.test(match[1]) ? match[1] : 'repo';
}

async function isPythonRepo(dir: string): Promise<boolean> {
    for (const f of ['requirements.txt', 'setup.py', 'pyproject.toml', 'Pipfile']) {
        if (await fs.pathExists(path.join(dir, f))) return true;
    }
    return false;
}
