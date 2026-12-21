/**
 * The demo's loop on its sample project, each step through Rigour's own code: setup switches the repository on,
 * `rigour brief` tells the agent the team's rules before it writes, `rigour review` checks what it wrote, and
 * `rigour learn` turns the fix into a rule the next review runs.
 */
import chalk from 'chalk';
import { buildFileBriefing, fileBriefingText, reviewChange, type ReviewResult } from '@rigour-labs/core';
import type { DemoOptions } from './demo-helpers.js';
import { narrate, printCommand, printStep, simulateCodeWrite } from './demo-display.js';
import {
    BILLING_TS, BILLING_TS_FIXED, DEMO_TASK, HTTP_TS, HTTP_TS_FIXED, STATUS_TS, demoCommit, writeDemoFile,
} from './demo-scaffold.js';
import { briefCommand } from './brief.js';
import { enableHere } from './personal.js';
import { learnCommand } from './learn.js';
import { loadConfig } from './review-config.js';
import { printHuman } from './review-human.js';

/** Step 1: what `rigour setup` does inside this repository. Nothing outside the demo's folder is installed. */
export async function runSetupStep(dir: string, options: DemoOptions): Promise<void> {
    await printStep(1, 'Setup', options);
    await printCommand('rigour setup', options);
    if (enableHere(dir)) console.log(chalk.green('✔ Switched on for this repository (a marker and .rigour/ in .git/info/exclude; nothing to commit)'));
    console.log(chalk.dim('  In your own repository it also installs the agent hooks once per machine and git\'s pre-push hook.'));
    console.log(chalk.dim('  The demo leaves those out: it changes nothing outside its own temporary folder.'));
}

/** Step 2: the briefing the agent gets before it writes, from the repository's AGENTS.md. */
export async function runBriefStep(dir: string, options: DemoOptions): Promise<void> {
    await printStep(2, 'Brief before work', options);
    await narrate(`The agent's task: "${DEMO_TASK}". Before it writes, Rigour tells it the team's rules for that code.`, options);
    await printCommand(`rigour brief "${DEMO_TASK}" --files src/billing.ts`, options);
    await briefCommand(dir, DEMO_TASK, { files: 'src/billing.ts' });
}

/** Step 3: the agent's change, and what the review finds in it. */
export async function runReviewStep(dir: string, options: DemoOptions): Promise<void> {
    await printStep(3, 'Review after the change', options);
    await simulateCodeWrite('src/billing.ts', lines(BILLING_TS), options);
    await writeDemoFile(dir, 'src/billing.ts', BILLING_TS);
    await review(dir, options);
}

/** Step 4: the agent's fix, a clean review, and the rule `rigour learn` takes from the fix. */
export async function runLearnStep(dir: string, options: DemoOptions): Promise<void> {
    await printStep(4, 'Fix, then learn from it', options);
    if (options.hooks || options.cinematic) {
        // What Claude Code's edit hook adds to the agent's context before its first edit of a file (rigour hooks brief-file).
        await narrate('With Claude Code, the edit hook briefs the agent before its first edit of each file. For src/http.ts:', options);
        console.log(fileBriefingText(buildFileBriefing(dir, 'src/http.ts')));
        console.log('');
    }
    await narrate('The agent drops the made-up package, and fixes the helper so it no longer follows redirects:', options);
    console.log(chalk.red(`    - ${changedLine(HTTP_TS, HTTP_TS_FIXED, 'before')}`));
    console.log(chalk.green(`    + ${changedLine(HTTP_TS, HTTP_TS_FIXED, 'after')}\n`));
    await writeDemoFile(dir, 'src/billing.ts', BILLING_TS_FIXED);
    await writeDemoFile(dir, 'src/http.ts', HTTP_TS_FIXED);
    await review(dir, options);
    demoCommit(dir, ['src/billing.ts'], 'feat: send invoices to the customer webhook');
    demoCommit(dir, ['src/http.ts'], 'fix: postWithRetry no longer follows redirects');
    await narrate('Both are committed. The fix to src/http.ts is the one worth learning from:', options);
    await printCommand('rigour learn HEAD', options);
    await learnCommand(dir, 'HEAD', {});
}

/** Step 5: a later change repeats the bug in another file, and the learned rule points at it (as advice, unless learned with --block). */
export async function runNextChangeStep(dir: string, options: DemoOptions): Promise<void> {
    await printStep(5, 'The next change', options);
    await narrate('Later, an agent adds a status callback with a plain fetch, the same bug in a new file:', options);
    await simulateCodeWrite('src/status.ts', lines(STATUS_TS), options);
    await writeDemoFile(dir, 'src/status.ts', STATUS_TS);
    await review(dir, options);
}

/**
 * `rigour review` of the uncommitted changes: the command's own verdict and findings, as it prints them. The readiness
 * table it prints after them is left out to keep the demo short. Keeps nothing in ~/.rigour: not the person's history.
 */
export async function review(dir: string, options: DemoOptions): Promise<ReviewResult> {
    await printCommand('rigour review', options);
    const started = Date.now();
    const config = await loadConfig(dir, {});
    const result = await reviewChange({ cwd: dir, config, record: false, typed: true });
    printHuman(result, { cwd: dir, scope: 'your uncommitted changes', ms: Date.now() - started, receipt: null });
    return result;
}

function lines(text: string): string[] {
    return text.trimEnd().split('\n');
}

/** The one line a fix changed, as it read before or after. */
function changedLine(before: string, after: string, side: 'before' | 'after'): string {
    const a = before.split('\n');
    const b = after.split('\n');
    const i = a.findIndex((line, n) => line !== b[n]);
    return (side === 'before' ? a[i] : b[i]).trim();
}

