/**
 * The last resort for a command that throws: one readable line on stderr and exit 1, never a stack trace. The stack
 * is printed under RIGOUR_DEBUG=1, for whoever is debugging Rigour itself.
 */
import chalk from 'chalk';

/** The error's message, first line only: what a person reads to know what failed. */
export function errorLine(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return message.split('\n')[0].trim() || (error instanceof Error ? error.name : 'unknown error');
}

/** Prints the error as one line (and the stack under RIGOUR_DEBUG) and returns the exit code to use. */
export function reportUncaught(error: unknown, env: NodeJS.ProcessEnv = process.env): number {
    console.error(chalk.red(`rigour: ${errorLine(error)}`));
    if (env.RIGOUR_DEBUG && error instanceof Error && error.stack) console.error(chalk.dim(error.stack));
    else console.error(chalk.dim('  (RIGOUR_DEBUG=1 shows where it failed)'));
    return 1;
}
