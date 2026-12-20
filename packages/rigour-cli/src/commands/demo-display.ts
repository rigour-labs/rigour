import chalk from 'chalk';
import type { DemoOptions } from './demo-helpers.js';
import { pause, typewrite, getMultiplier, sleep } from './demo-helpers.js';
import { reviewCommandFor } from '../cli-help.js';

// ── Banner ───────────────────────────────────────────────────────────

export function printBanner(version: string): void {
    console.log(chalk.bold.cyan(`
   ____  _
  / __ \\(_)____ ___  __  __ _____
 / /_/ // // __ \`/ / / / / // ___/
/ _, _// // /_/ // /_/ / / // /
/_/ |_|/_/ \\__, / \\__,_/_/ /_/
          /____/
    `));
    console.log(chalk.dim(`  Rigour ${version}\n`));
}

// ── Steps ────────────────────────────────────────────────────────────

/** A step's heading, after a short pause so each step reads on its own. */
export async function printStep(n: number, title: string, options: DemoOptions): Promise<void> {
    await pause(700, options);
    console.log(chalk.bold.cyan(`\n━━ ${n}. ${title} ${'━'.repeat(Math.max(4, 44 - title.length))}\n`));
}

/** What happens next, in the demo's own words (never Rigour's output). */
export async function narrate(text: string, options: DemoOptions): Promise<void> {
    await typewrite(chalk.white(text), options);
    await pause(300, options);
}

/** The command whose real output follows. */
export async function printCommand(command: string, options: DemoOptions): Promise<void> {
    await typewrite(chalk.bold.green(`$ ${command}`), options, 30);
    await pause(250, options);
}

/** A file the agent writes: line by line when cinematic, otherwise in full at once. */
export async function simulateCodeWrite(filename: string, lines: string[], options: DemoOptions): Promise<void> {
    console.log(chalk.blue.bold(`  Agent writes ${filename}`));
    const delay = options.cinematic ? 45 * getMultiplier(options) : 0;
    for (const line of lines) {
        console.log(chalk.dim(`    ${line}`));
        if (delay) await sleep(delay);
    }
    console.log('');
}

// ── Closing ──────────────────────────────────────────────────────────

/**
 * The one line the demo ends on: the review to run on your own branch, through npx (nothing to install), against the
 * default branch of the repository the demo was run from, as the welcome screen names it.
 */
export async function printClosing(options: DemoOptions, base: string | undefined): Promise<void> {
    await pause(600, options);
    console.log(chalk.bold.cyan(`\n${'━'.repeat(50)}`));
    console.log(chalk.bold(`Try it on your own branch: ${reviewCommandFor(base, 'npx @rigour-labs/cli')}`));
}
